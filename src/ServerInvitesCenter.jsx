import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'

function getInviteUrl(token) {
  return `${window.location.origin}/invite/${token}`
}

function inviteIsActive(invite) {
  return !invite.revoked_at
    && (!invite.expires_at || new Date(invite.expires_at).getTime() > Date.now())
    && (invite.max_uses === null || invite.use_count < invite.max_uses)
}

async function fetchInvites(serverId) {
  const { data, error } = await supabase.rpc('list_server_invites', {
    p_server_id: serverId,
  })
  if (error) throw error
  return data || []
}

export default function ServerInvitesCenter({ server, onClose, initialMode = 'create' }) {
  const [mode, setMode] = useState(initialMode)
  const [expiration, setExpiration] = useState('7')
  const [maxUses, setMaxUses] = useState('unlimited')
  const [invites, setInvites] = useState([])
  const [createdUrl, setCreatedUrl] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const canCreate = server.permissions?.includes('invites.create')
  const canManage = server.permissions?.includes('invites.manage')

  const loadInvites = useCallback(async () => {
    if (!canManage) return
    try {
      setInvites(await fetchInvites(server.id))
    } catch (loadError) {
      setError(loadError.message || 'Could not load invitations.')
    } finally {
      setLoading(false)
    }
  }, [canManage, server.id])

  useEffect(() => {
    if (!canManage) return undefined
    let active = true
    fetchInvites(server.id)
      .then(data => {
        if (active) setInvites(data)
      })
      .catch(loadError => {
        if (active) setError(loadError.message || 'Could not load invitations.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [canManage, server.id])

  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [busy, onClose])

  async function createInvite(event) {
    event.preventDefault()
    if (!canCreate) return
    setBusy(true)
    setError('')
    setNotice('')
    setCreatedUrl('')
    try {
      const expiresAt = expiration === 'permanent'
        ? null
        : new Date(Date.now() + Number(expiration) * 24 * 60 * 60 * 1000).toISOString()
      const { data: token, error: createError } = await supabase.rpc('create_server_invite', {
        p_server_id: server.id,
        p_expires_at: expiresAt,
        p_max_uses: maxUses === 'unlimited' ? null : Number(maxUses),
      })
      if (createError) throw createError
      if (!token) throw new Error('The invitation was created without a link token.')
      const url = getInviteUrl(token)
      setCreatedUrl(url)
      await loadInvites()
      try {
        await navigator.clipboard.writeText(url)
        setNotice('Invitation created and copied to your clipboard.')
      } catch {
        setNotice('Invitation created. Copy the link below to share it.')
      }
    } catch (createError) {
      setError(createError.message || 'Could not create an invitation.')
    } finally {
      setBusy(false)
    }
  }

  async function copyInvite(token) {
    setError('')
    setNotice('')
    try {
      await navigator.clipboard.writeText(getInviteUrl(token))
      setNotice('Invite link copied.')
    } catch (copyError) {
      setError(copyError.message || 'Clipboard access was denied. Select and copy the link instead.')
    }
  }

  async function revokeInvite(invite) {
    if (!window.confirm('Revoke this invitation? Anyone who has not used it will no longer be able to join.')) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { error: revokeError } = await supabase.rpc('revoke_server_invite', {
        p_invite_id: invite.id,
      })
      if (revokeError) throw revokeError
      await loadInvites()
      setNotice('Invitation revoked.')
    } catch (revokeError) {
      setError(revokeError.message || 'Could not revoke this invitation.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop server-admin-backdrop" onMouseDown={event => {
      if (event.target === event.currentTarget && !busy) onClose()
    }}>
      <section className="profile-dialog workspace-dialog invites-dialog" role="dialog" aria-modal="true" aria-labelledby="server-invites-title">
        <div className="dialog-heading server-admin-heading">
          <div>
            <p className="page-eyebrow">SERVER SETTINGS</p>
            <h2 id="server-invites-title">Invitations</h2>
            <p>{server.name} <span aria-hidden="true">·</span> Create and manage server links.</p>
          </div>
          <button className="icon-button" type="button" aria-label="Close invitations" onClick={onClose} disabled={busy}>×</button>
        </div>

        <div className="invite-tabs" role="tablist" aria-label="Invitation sections">
          {canCreate && <button type="button" role="tab" aria-selected={mode === 'create'} onClick={() => setMode('create')}>Create invite</button>}
          {canManage && <button type="button" role="tab" aria-selected={mode === 'manage'} onClick={() => setMode('manage')}>Manage invites</button>}
        </div>

        {error && <p className="dialog-error" role="alert">{error}</p>}
        {notice && <p className="dialog-notice" role="status">{notice}</p>}

        {mode === 'create' && canCreate && (
          <form className="profile-form invite-create-form" onSubmit={createInvite}>
            <label>
              Expiration
              <select value={expiration} onChange={event => setExpiration(event.target.value)} disabled={busy}>
                <option value="1">1 day</option>
                <option value="7">7 days</option>
                <option value="30">30 days</option>
                <option value="permanent">Never (permanent)</option>
              </select>
            </label>
            <label>
              Maximum uses
              <select value={maxUses} onChange={event => setMaxUses(event.target.value)} disabled={busy}>
                <option value="unlimited">Unlimited</option>
                <option value="1">1 use</option>
                <option value="5">5 uses</option>
                <option value="10">10 uses</option>
                <option value="25">25 uses</option>
              </select>
            </label>
            <div className="dialog-actions">
              <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Creating...' : 'Create invite link'}</button>
            </div>
            {createdUrl && (
              <label>
                Invitation link
                <input value={createdUrl} readOnly onFocus={event => event.target.select()} aria-label="New invitation link" />
              </label>
            )}
          </form>
        )}

        {mode === 'manage' && canManage && (
          <section className="invite-list" aria-label="Existing invitations">
            {loading ? <p className="sidebar-hint">Loading invitations...</p> : invites.length === 0
              ? <p className="sidebar-hint">No invitations have been created for this server.</p>
              : invites.map(invite => {
                const active = inviteIsActive(invite)
                return (
                  <article className={`invite-item${active ? ' invite-item-active' : ''}`} key={invite.id}>
                    <div className="invite-item-heading">
                      <strong className={`invite-status${active ? ' invite-status-active' : ''}`}>
                        {active ? 'Active' : invite.revoked_at ? 'Revoked' : 'Expired or used up'}
                      </strong>
                      <small>{invite.creator_username ? `Created by @${invite.creator_username}` : 'Creator unavailable'}</small>
                    </div>
                    <p>
                      Created {new Date(invite.created_at).toLocaleString()}
                      {' · '}
                      {invite.expires_at ? `Expires ${new Date(invite.expires_at).toLocaleString()}` : 'Never expires'}
                      {' · '}
                      {invite.use_count}{invite.max_uses ? ` / ${invite.max_uses}` : ''} uses
                    </p>
                    <input
                      className="invite-link-field"
                      aria-label="Invitation URL"
                      value={getInviteUrl(invite.token)}
                      readOnly
                      onFocus={event => event.target.select()}
                    />
                    <div className="invite-item-actions">
                      <button className="text-button" type="button" onClick={() => copyInvite(invite.token)} disabled={busy}>Copy link</button>
                      {active && <button className="text-button member-remove-action" type="button" onClick={() => revokeInvite(invite)} disabled={busy}>Revoke</button>}
                    </div>
                  </article>
                )
              })}
          </section>
        )}
      </section>
    </div>
  )
}
