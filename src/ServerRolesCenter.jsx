import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from './supabase'

const permissionCatalog = [
  ['server.manage', 'Manage server settings'],
  ['members.manage', 'Manage server members'],
  ['members.roles.manage', 'Manage roles and assignments'],
  ['channels.manage', 'Manage categories and channels'],
  ['channels.private.manage', 'Manage private-channel access'],
  ['invites.create', 'Create invitations'],
  ['invites.manage', 'View and revoke invitations'],
]

const emptyDraft = {
  name: '',
  description: '',
  color: '#8b8fa8',
  position: 0,
  permissions: {},
}

async function fetchRoleData(serverId) {
  const [roleResult, assignmentResult] = await Promise.all([
    supabase
      .from('server_roles')
      .select('id, name, description, color, position, permissions, system_key, is_default')
      .eq('server_id', serverId)
      .order('position', { ascending: false }),
    supabase
      .from('server_member_roles')
      .select('user_id, role_id')
      .eq('server_id', serverId),
  ])
  if (roleResult.error) throw roleResult.error
  if (assignmentResult.error) throw assignmentResult.error
  return {
    roles: roleResult.data || [],
    assignments: assignmentResult.data || [],
  }
}

export default function ServerRolesCenter({ server, userId, members, onClose, onChanged }) {
  const [roles, setRoles] = useState([])
  const [assignments, setAssignments] = useState([])
  const [selectedRoleId, setSelectedRoleId] = useState('')
  const [draft, setDraft] = useState(emptyDraft)
  const [isNewRole, setIsNewRole] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const canManage = server.permissions?.includes('members.roles.manage')
  const isOwner = server.role === 'owner'

  const loadRoles = useCallback(async (preferredRoleId = selectedRoleId) => {
    try {
      const { roles: nextRoles, assignments: nextAssignments } = await fetchRoleData(server.id)
      setRoles(nextRoles)
      setAssignments(nextAssignments)
      const selected = nextRoles.find(role => role.id === preferredRoleId) || nextRoles[0]
      if (selected) {
        setSelectedRoleId(selected.id)
        setDraft({ ...emptyDraft, ...selected, permissions: selected.permissions || {} })
      } else {
        setSelectedRoleId('')
        setDraft(emptyDraft)
      }
    } catch (loadError) {
      setError(loadError.message || 'Could not load server roles.')
    } finally {
      setLoading(false)
    }
  }, [selectedRoleId, server.id])

  useEffect(() => {
    let active = true
    fetchRoleData(server.id)
      .then(({ roles: nextRoles, assignments: nextAssignments }) => {
        if (!active) return
        setRoles(nextRoles)
        setAssignments(nextAssignments)
        if (nextRoles[0]) {
          setSelectedRoleId(nextRoles[0].id)
          setDraft({ ...emptyDraft, ...nextRoles[0], permissions: nextRoles[0].permissions || {} })
        }
      })
      .catch(loadError => {
        if (active) setError(loadError.message || 'Could not load server roles.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [server.id])

  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [busy, onClose])

  const myTopPosition = useMemo(() => {
    if (isOwner) return Number.POSITIVE_INFINITY
    const myRoleIds = new Set(assignments.filter(item => item.user_id === userId).map(item => item.role_id))
    return Math.max(0, ...roles.filter(role => myRoleIds.has(role.id)).map(role => role.position))
  }, [assignments, isOwner, roles, userId])

  const selectedRole = roles.find(role => role.id === selectedRoleId)
  const selectedRoleHasHigherMember = !isOwner && selectedRole && assignments.some(assignment => {
    if (assignment.role_id !== selectedRole.id) return false
    const member = members.find(item => item.user_id === assignment.user_id)
    if (!member) return false
    return member.role === 'owner'
      || Math.max(0, ...(member.roles || []).map(role => role.position)) >= myTopPosition
  })
  const canEditSelected = canManage && selectedRole
    && !selectedRoleHasHigherMember
    && (isOwner || (!selectedRole.system_key && selectedRole.position < myTopPosition))
  const visiblePermissions = permissionCatalog.filter(([permission]) => (
    isOwner || server.permissions?.includes(permission)
  ))

  function selectRole(role) {
    setIsNewRole(false)
    setSelectedRoleId(role.id)
    setDraft({ ...emptyDraft, ...role, permissions: role.permissions || {} })
    setError('')
    setNotice('')
  }

  function startNewRole() {
    setIsNewRole(true)
    setSelectedRoleId('')
    setDraft(emptyDraft)
    setError('')
    setNotice('')
  }

  function setPermission(permission, value) {
    setDraft(current => {
      const permissions = { ...current.permissions }
      if (value === 'inherit') delete permissions[permission]
      else permissions[permission] = value === 'allow'
      return { ...current, permissions }
    })
  }

  async function saveRole(event) {
    event.preventDefault()
    if (!canManage) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const args = {
        p_server_id: server.id,
        p_name: draft.name.trim(),
        p_description: draft.description.trim(),
        p_color: draft.color,
        p_permissions: draft.permissions,
      }
      let roleIdToSelect = selectedRoleId
      if (isNewRole) {
        const { data: roleId, error: createError } = await supabase.rpc('create_server_role', args)
        if (createError) throw createError
        roleIdToSelect = roleId
        setIsNewRole(false)
      } else {
        const { error: updateError } = await supabase.rpc('update_server_role', {
          ...args,
          p_role_id: selectedRoleId,
          p_position: Number(draft.position),
        })
        if (updateError) throw updateError
      }
      await loadRoles(roleIdToSelect)
      onChanged?.()
      setNotice('Role saved.')
    } catch (saveError) {
      setError(saveError.message || 'Could not save this role.')
    } finally {
      setBusy(false)
    }
  }

  async function deleteRole() {
    if (!selectedRole || selectedRole.system_key || selectedRole.is_default) return
    if (!window.confirm(`Delete "${selectedRole.name}"? Members assigned to it will keep the default Member role.`)) return
    setBusy(true)
    setError('')
    try {
      const { error: deleteError } = await supabase.rpc('delete_server_role', {
        p_server_id: server.id,
        p_role_id: selectedRole.id,
      })
      if (deleteError) throw deleteError
      setSelectedRoleId('')
      setIsNewRole(false)
      await loadRoles()
      onChanged?.()
      setNotice('Role deleted. Affected members retain their default role.')
    } catch (deleteError) {
      setError(deleteError.message || 'Could not delete this role.')
    } finally {
      setBusy(false)
    }
  }

  async function assignRole(user, role, assign) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { error: assignError } = await supabase.rpc('set_server_member_role', {
        p_server_id: server.id,
        p_user_id: user,
        p_role_id: role.id,
        p_assign: assign,
      })
      if (assignError) throw assignError
      await loadRoles()
      onChanged?.()
    } catch (assignError) {
      setError(assignError.message || 'Could not update this member’s roles.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop server-admin-backdrop" onMouseDown={event => {
      if (event.target === event.currentTarget && !busy) onClose()
    }}>
      <section className="profile-dialog workspace-dialog roles-dialog" role="dialog" aria-modal="true" aria-labelledby="server-roles-title">
        <div className="dialog-heading server-admin-heading">
          <div>
            <p className="page-eyebrow">SERVER SETTINGS</p>
            <h2 id="server-roles-title">Roles</h2>
            <p>{server.name} <span aria-hidden="true">·</span> Manage access and role order.</p>
          </div>
          <button className="icon-button" type="button" aria-label="Close roles" onClick={onClose} disabled={busy}>×</button>
        </div>

        {!canManage && <p className="dialog-error" role="alert">You do not have permission to manage roles in this server.</p>}
        {error && <p className="dialog-error" role="alert">{error}</p>}
        {notice && <p className="dialog-notice" role="status">{notice}</p>}
        {loading ? <p className="role-loading">Loading roles...</p> : (
          <div className="role-center-layout">
            <aside className="role-browser">
              <div className="role-browser-heading">
                <div>
                  <h3>Server roles</h3>
                  <p>Higher roles appear first.</p>
                </div>
                <span className="role-count">{roles.length}</span>
              </div>
              <nav className="role-list" aria-label="Server roles">
                {roles.map(role => (
                  <button
                    type="button"
                    className={role.id === selectedRoleId && !isNewRole ? 'selected' : ''}
                    key={role.id}
                    onClick={() => selectRole(role)}
                    disabled={busy}
                    aria-current={role.id === selectedRoleId && !isNewRole ? 'true' : undefined}
                  >
                    <span className="role-color-dot" style={{ '--role-color': role.color, backgroundColor: role.color }} />
                    <span className="role-list-copy">
                      <span>{role.name}</span>
                      <small>{role.system_key ? 'Built in' : role.is_default ? 'Default' : 'Custom'}</small>
                    </span>
                    <span className="role-member-count" aria-label={`${assignments.filter(item => item.role_id === role.id).length} members`}>
                      {assignments.filter(item => item.role_id === role.id).length}
                    </span>
                  </button>
                ))}
                {canManage && (
                  <button className="role-create-button" type="button" onClick={startNewRole} disabled={busy}>
                    <span aria-hidden="true">+</span>
                    New role
                  </button>
                )}
              </nav>
            </aside>

            {(isNewRole || selectedRole) ? (
              <form className="role-editor" onSubmit={saveRole}>
                <div className="role-editor-title">
                  <div>
                    <p className="page-eyebrow">{isNewRole ? 'NEW ROLE' : 'ROLE DETAILS'}</p>
                    <h3>{isNewRole ? 'Create a role' : selectedRole.name}</h3>
                    <p className="role-editor-summary">Set the role’s appearance, permissions, and members.</p>
                  </div>
                  {selectedRole?.system_key && <span className="role-system-label">Built in</span>}
                </div>

                <section className="role-detail-section">
                  <div className="role-section-heading">
                    <div>
                      <h4>Details</h4>
                      <p>Choose a clear name and colour for this role.</p>
                    </div>
                  </div>
                  <div className="role-details-grid">
                    <label className="role-name-field">
                      Role name
                      <input value={draft.name} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} maxLength={48} required disabled={!canEditSelected && !isNewRole || busy} />
                    </label>
                    <label className="role-color-label">
                      Role colour
                      <span className="role-color-inputs">
                        <input type="color" aria-label="Choose role colour" value={draft.color} onChange={event => setDraft(value => ({ ...value, color: event.target.value }))} disabled={!canEditSelected && !isNewRole || busy} />
                        <input aria-label="Role colour HEX value" value={draft.color} onChange={event => setDraft(value => ({ ...value, color: event.target.value }))} pattern="#[0-9A-Fa-f]{6}" maxLength={7} disabled={!canEditSelected && !isNewRole || busy} />
                      </span>
                    </label>
                    <label className="role-description-field">
                      Description
                      <textarea value={draft.description} onChange={event => setDraft(value => ({ ...value, description: event.target.value }))} maxLength={240} rows={2} disabled={!canEditSelected && !isNewRole || busy} />
                    </label>
                    {!isNewRole && (
                      <label className="role-position-field">
                        Hierarchy position
                        <input type="number" min="0" max={Number.isFinite(myTopPosition) ? Math.max(0, myTopPosition - 1) : undefined} value={draft.position} onChange={event => setDraft(value => ({ ...value, position: event.target.value }))} disabled={!canEditSelected || busy} />
                        <small>Higher positions sit above lower roles.</small>
                      </label>
                    )}
                  </div>
                </section>

                <section className="role-permission-list">
                  <div className="role-section-heading">
                    <div>
                      <h4>Permissions</h4>
                      <p>Explicit denies override permissions from other roles.</p>
                    </div>
                  </div>
                  <div className="role-permission-items">
                    {visiblePermissions.map(([permission, label]) => (
                      <label className="role-permission-row" key={permission}>
                        <span>{label}</span>
                        <select
                          value={draft.permissions[permission] === true ? 'allow' : draft.permissions[permission] === false ? 'deny' : 'inherit'}
                          onChange={event => setPermission(permission, event.target.value)}
                          disabled={!canEditSelected && !isNewRole || busy}
                        >
                          <option value="inherit">No override</option>
                          <option value="allow">Allow</option>
                          <option value="deny">Deny</option>
                        </select>
                      </label>
                    ))}
                  </div>
                </section>

                {!isNewRole && (
                  <section className="role-member-assignments">
                    <div className="role-section-heading">
                      <div>
                        <h4>Members</h4>
                        <p>Choose who should have this role.</p>
                      </div>
                      <span className="role-count">
                        {assignments.filter(item => item.role_id === selectedRole.id).length}
                      </span>
                    </div>
                    <div className="role-member-list">
                      {members.length === 0 && <p className="role-empty-members">No members are available in this server yet.</p>}
                      {members.map(member => {
                        const assigned = assignments.some(item => item.user_id === member.user_id && item.role_id === selectedRole.id)
                        const memberName = member.profile?.display_name || member.profile?.username || member.user_id
                        const manageable = member.user_id !== userId
                          && member.role !== 'owner'
                          && (isOwner || (
                            selectedRole.position < myTopPosition
                            && !member.roles?.some(role => role.position >= myTopPosition)
                          ))
                        return (
                          <label className="role-member-row" key={member.user_id}>
                            <span>{memberName}</span>
                            <input
                              type="checkbox"
                              checked={assigned}
                              onChange={event => assignRole(member.user_id, selectedRole, event.target.checked)}
                              disabled={!canManage || !manageable || busy}
                            />
                          </label>
                        )
                      })}
                    </div>
                  </section>
                )}

                <div className="dialog-actions role-editor-actions">
                  {!isNewRole && !selectedRole?.system_key && !selectedRole?.is_default && canEditSelected && (
                    <button className="text-button member-remove-action" type="button" onClick={deleteRole} disabled={busy}>Delete role</button>
                  )}
                  {((isNewRole && canManage) || canEditSelected) && (
                    <button className="primary-button" type="submit" disabled={busy}>
                      {busy ? (isNewRole ? 'Creating...' : 'Saving...') : isNewRole ? 'Create role' : 'Save role'}
                    </button>
                  )}
                </div>
              </form>
            ) : (
              <div className="role-empty-state">
                <p className="page-eyebrow">ROLE SETTINGS</p>
                <h3>Select a role</h3>
                <p>Choose a role from the list to review its access. Create a new role when you need a different set of permissions.</p>
                {canManage && <button className="secondary-button" type="button" onClick={startNewRole}>Create a role</button>}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
