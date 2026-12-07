import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from './supabase'
import { ServerWorkspaceContext } from './ServerWorkspaceContext'
import ServerInvitesCenter from './ServerInvitesCenter'
import ServerRolesCenter from './ServerRolesCenter'

function errorText(error) {
  const code = error && typeof error.code === 'string' ? error.code : ''
  const message = error && typeof error.message === 'string' ? error.message : ''
  if (
    message.toLowerCase().includes('is_official')
    || message.toLowerCase().includes('is_archived')
  ) {
    return 'Apply 20261208000000_owner_bug_reporting.sql to enable official-server and channel archive management.'
  }
  if (
    message.toLowerCase().includes('server_roles')
    || message.toLowerCase().includes('server_invites')
    || message.toLowerCase().includes('get_my_server_permissions')
    || message.toLowerCase().includes('has_server_permission')
    || message.toLowerCase().includes('remove_server_member')
  ) {
    return 'Apply 20261209000000_server_roles_and_invites.sql to enable server roles and invitations.'
  }
  if (
    code === 'PGRST202'
    || code === 'PGRST205'
    || message.toLowerCase().includes('server_members')
    && message.toLowerCase().includes('schema cache')
  ) {
    return 'Server features are not set up in Supabase yet. Apply 20261207001800_server_foundation.sql.'
  }
  if (message) return message
  return 'The server request failed. Please try again.'
}

function displayInitial(name) {
  return name?.trim()?.[0]?.toUpperCase() || 'S'
}

function legacyRolePermissions(role) {
  if (role === 'owner' || role === 'admin') {
    return ['server.manage', 'members.manage', 'channels.manage', 'channels.private.manage']
  }
  if (role === 'moderator') return ['channels.manage', 'channels.private.manage']
  return []
}

async function fetchMembershipServers(userId) {
  let result = await supabase
    .from('server_members')
    .select('role, joined_at, server:servers(id, name, description, category, visibility, discovery_enabled, is_official)')
    .eq('user_id', userId)
    .order('joined_at', { ascending: true })

  if (
    result.error
    && typeof result.error.message === 'string'
    && result.error.message.toLowerCase().includes('is_official')
  ) {
    result = await supabase
      .from('server_members')
      .select('role, joined_at, server:servers(id, name, description, category, visibility, discovery_enabled)')
      .eq('user_id', userId)
      .order('joined_at', { ascending: true })
  }

  if (result.error) throw result.error
  const servers = (result.data || [])
    .filter(row => row.server)
    .map(row => ({
      ...row.server,
      is_official: typeof row.server.is_official === 'boolean' ? row.server.is_official : null,
      role: row.role,
    }))
  return Promise.all(servers.map(async server => {
    const { data, error } = await supabase.rpc('get_my_server_permissions', {
      p_server_id: server.id,
    })
    if (error) {
      const missingFunction = error.code === 'PGRST202'
        || error.message?.toLowerCase().includes('get_my_server_permissions')
      if (!missingFunction) throw error
      return {
        ...server,
        permissions: legacyRolePermissions(server.role),
        roleSystemReady: false,
      }
    }
    return { ...server, permissions: data || [], roleSystemReady: true }
  }))
}

export function ServerNavigation({
  userId,
  footer,
  mobileMenuOpen,
  onMobileMenuClose,
  onMobileMenuToggle,
  onOpenBugReports,
  onScopeChange,
  onSchemaReady,
  children,
}) {
  const [servers, setServers] = useState([])
  const [selectedServer, setSelectedServer] = useState(null)
  const [selectedChannel, setSelectedChannel] = useState(null)
  const [categories, setCategories] = useState([])
  const [channels, setChannels] = useState([])
  const [memberIds, setMemberIds] = useState([])
  const [members, setMembers] = useState([])
  const [categoryEdits, setCategoryEdits] = useState({})
  const [channelEdits, setChannelEdits] = useState({})
  const [page, setPage] = useState('chat')
  const [serverLoading, setServerLoading] = useState(false)
  const [serverError, setServerError] = useState('')
  const [serverNotice, setServerNotice] = useState('')
  const [directory, setDirectory] = useState([])
  const [directoryLoading, setDirectoryLoading] = useState(false)
  const [directoryError, setDirectoryError] = useState('')
  const [directoryAttempt, setDirectoryAttempt] = useState(0)
  const [directorySearch, setDirectorySearch] = useState('')
  const [busy, setBusy] = useState(false)
  const structureRequestRef = useRef(0)
  const contextMenuRef = useRef(null)
  const serverRoleSystemReadyRef = useRef(new Map())
  const [dialog, setDialog] = useState('')
  const [settingsSection, setSettingsSection] = useState('')
  const [roleDialogOpen, setRoleDialogOpen] = useState(false)
  const [inviteDialogMode, setInviteDialogMode] = useState('')
  const [contextMenu, setContextMenu] = useState(null)
  const [deleteNameDraft, setDeleteNameDraft] = useState('')
  const [deleteAcknowledged, setDeleteAcknowledged] = useState(false)
  const [leaveAcknowledged, setLeaveAcknowledged] = useState(false)
  const [serverDraft, setServerDraft] = useState({
    name: '',
    description: '',
    category: 'Other',
    visibility: 'private',
    discoveryEnabled: false,
  })
  const [settingsDraft, setSettingsDraft] = useState(null)
  const [categoryDraft, setCategoryDraft] = useState('')
  const [channelDraft, setChannelDraft] = useState({
    name: '',
    topic: '',
    categoryId: '',
    channelType: 'text',
    isPrivate: false,
  })
  const [memberSearchDraft, setMemberSearchDraft] = useState('')

  const loadServers = useCallback(async () => {
    const joinedServers = await fetchMembershipServers(userId)
    serverRoleSystemReadyRef.current = new Map(
      joinedServers.map(server => [server.id, server.roleSystemReady])
    )
    setServers(joinedServers)
    return joinedServers
  }, [userId])

  const loadStructure = useCallback(async serverId => {
    const requestId = ++structureRequestRef.current
    const roleSystemReady = serverRoleSystemReadyRef.current.get(serverId) === true
    const emptyResult = Promise.resolve({ data: [], error: null })
    setServerLoading(true)
    setServerError('')
    try {
      const [categoryResult, channelResult, memberResult, assignmentResult, roleResult] = await Promise.all([
        supabase
          .from('server_categories')
          .select('id, name, position')
          .eq('server_id', serverId)
          .order('position', { ascending: true }),
        (async () => {
          let result = await supabase
            .from('server_channels')
            .select('id, server_id, category_id, name, channel_type, topic, is_private, position, is_archived')
            .eq('server_id', serverId)
            .order('position', { ascending: true })
          if (
            result.error
            && typeof result.error.message === 'string'
            && result.error.message.toLowerCase().includes('is_archived')
          ) {
            result = await supabase
              .from('server_channels')
              .select('id, server_id, category_id, name, channel_type, topic, is_private, position')
              .eq('server_id', serverId)
              .order('position', { ascending: true })
          }
          return result
        })(),
        supabase
          .from('server_members')
          .select('user_id, role, joined_at')
          .eq('server_id', serverId),
        roleSystemReady
          ? supabase
            .from('server_member_roles')
            .select('user_id, role_id')
            .eq('server_id', serverId)
          : emptyResult,
        roleSystemReady
          ? supabase
            .from('server_roles')
            .select('id, name, color, position, permissions')
            .eq('server_id', serverId)
          : emptyResult,
      ])
      if (categoryResult.error) throw categoryResult.error
      if (channelResult.error) throw channelResult.error
      if (memberResult.error) throw memberResult.error
      if (assignmentResult.error) throw assignmentResult.error
      if (roleResult.error) throw roleResult.error

      const nextCategories = categoryResult.data || []
      const nextChannels = (channelResult.data || []).map(channel => ({
        ...channel,
        is_archived: Boolean(channel.is_archived),
      }))
      const memberRows = memberResult.data || []
      const rolesById = Object.fromEntries((roleResult.data || []).map(role => [role.id, role]))
      const rolesByUser = new Map()
      for (const assignment of assignmentResult.data || []) {
        const role = rolesById[assignment.role_id]
        if (!role) continue
        const assignedRoles = rolesByUser.get(assignment.user_id) || []
        assignedRoles.push(role)
        rolesByUser.set(assignment.user_id, assignedRoles)
      }
      const nextMemberIds = memberRows.map(member => member.user_id)
      const profileResult = nextMemberIds.length
        ? await supabase
          .from('profiles')
          .select('id, username, display_name')
          .in('id', nextMemberIds)
        : { data: [], error: null }
      if (profileResult.error) throw profileResult.error
      const profilesById = Object.fromEntries(
        (profileResult.data || []).map(profile => [profile.id, profile])
      )
      const nextMembers = memberRows.map(member => ({
        ...member,
        profile: profilesById[member.user_id] || null,
        roles: roleSystemReady
          ? rolesByUser.get(member.user_id) || []
          : [{
            id: `legacy-${member.role}`,
            name: member.role === 'owner' ? 'Owner'
              : member.role === 'admin' ? 'Administrator'
                : member.role === 'moderator' ? 'Moderator' : 'Member',
            color: member.role === 'owner' || member.role === 'admin' ? '#edb64b'
              : member.role === 'moderator' ? '#43b581' : '#8b8fa8',
            position: member.role === 'owner' ? Number.MAX_SAFE_INTEGER
              : member.role === 'admin' ? 100 : member.role === 'moderator' ? 50 : 0,
          }],
      }))
      if (requestId === structureRequestRef.current) {
        setCategories(nextCategories)
        setChannels(nextChannels)
        setMemberIds(nextMemberIds)
        setMembers(nextMembers)
        setCategoryEdits(Object.fromEntries(nextCategories.map(category => [
          category.id,
          { name: category.name, position: category.position },
        ])))
        setChannelEdits(Object.fromEntries(nextChannels.map(channel => [
          channel.id,
          {
            name: channel.name,
            topic: channel.topic,
            categoryId: channel.category_id || '',
            channelType: channel.channel_type,
            isPrivate: channel.is_private,
            position: channel.position,
          },
        ])))
      }
      return {
        categories: nextCategories,
        channels: nextChannels,
        memberIds: nextMemberIds,
        members: nextMembers,
      }
    } catch (error) {
      if (requestId === structureRequestRef.current) setServerError(errorText(error))
      throw error
    } finally {
      if (requestId === structureRequestRef.current) setServerLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    async function initializeServers() {
      try {
        const joinedServers = await loadServers()
        if (!active) return
        onSchemaReady(true)
        if (joinedServers.some(server => !server.roleSystemReady)) {
          setServerNotice('Server chat is working with existing roles. Apply 20261209000000_server_roles_and_invites.sql to enable custom roles and invitations.')
        } else {
          setServerNotice('')
        }
        const requestedServerId = new URLSearchParams(window.location.search).get('server')
        const requestedServer = requestedServerId
          ? joinedServers.find(server => server.id === requestedServerId)
          : null
        const initialServer = requestedServer || joinedServers.find(server => server.is_official)
        if (initialServer) {
          setSelectedServer(initialServer)
          setPage('overview')
          onScopeChange({
            page: 'overview',
            server: initialServer,
            channel: null,
            serverId: initialServer.id,
            channelId: null,
            memberIds: [],
          })
          if (requestedServer) {
            const nextUrl = new URL(window.location.href)
            nextUrl.searchParams.delete('server')
            window.history.replaceState({}, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`)
          }
        }
      } catch (error) {
        if (active) {
          setServerError(errorText(error))
          const message = error && typeof error.message === 'string'
            ? error.message.toLowerCase()
            : ''
          const schemaMissing = error?.code === 'PGRST205'
            || (message.includes('server_members') && message.includes('schema cache'))
          onSchemaReady(schemaMissing ? false : null)
        }
      }
    }

    initializeServers()
    return () => {
      active = false
    }
  }, [userId, loadServers, onSchemaReady, onScopeChange])

  useEffect(() => {
    if (!selectedServer) return
    let active = true
    async function refreshSelectedServer() {
      try {
        const structure = await loadStructure(selectedServer.id)
        if (!active) return
        const defaultChannel = selectedServer.is_official
          ? structure.channels.find(channel => channel.name === 'general' && !channel.is_archived)
          : null
        if (defaultChannel) {
          setSelectedChannel(defaultChannel)
          setPage('chat')
          onScopeChange({
            page: 'chat',
            server: selectedServer,
            channel: defaultChannel,
            serverId: selectedServer.id,
            channelId: defaultChannel.id,
            memberIds: structure.memberIds,
          })
          return
        }
        setSelectedChannel(null)
        setPage('overview')
        onScopeChange({
          page: 'overview',
          server: selectedServer,
          channel: null,
          serverId: selectedServer.id,
          channelId: null,
          memberIds: structure.memberIds,
        })
      } catch {
        if (active) {
          onScopeChange({
            page: 'overview',
            server: selectedServer,
            channel: null,
            serverId: selectedServer.id,
            channelId: null,
            memberIds: [],
          })
        }
      }
    }

    refreshSelectedServer()
    return () => {
      active = false
    }
  }, [selectedServer, loadStructure, onScopeChange])

  useEffect(() => {
    if (page !== 'directory') return undefined
    let active = true
    async function loadDirectory() {
      setDirectoryLoading(true)
      setDirectoryError('')
      try {
        const { data, error } = await supabase.rpc('list_discoverable_servers')
        if (error) throw error
        if (active) setDirectory(data || [])
      } catch (error) {
        if (active) setDirectoryError(errorText(error))
      } finally {
        if (active) setDirectoryLoading(false)
      }
    }

    loadDirectory()
    return () => {
      active = false
    }
  }, [page, directoryAttempt])

  useEffect(() => {
    if (!dialog || busy || roleDialogOpen || inviteDialogMode) return undefined
    function closeOnEscape(event) {
      if (event.key === 'Escape') setDialog('')
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [dialog, busy, roleDialogOpen, inviteDialogMode])

  useEffect(() => {
    if (dialog !== 'settings' || !settingsSection) return undefined
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`server-management-${settingsSection}`)?.scrollIntoView({
        block: 'start',
        behavior: 'smooth',
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [dialog, settingsSection])

  useEffect(() => {
    if (!contextMenu) return undefined
    const menu = contextMenuRef.current
    if (menu) {
      const bounds = menu.getBoundingClientRect()
      const left = Math.max(8, Math.min(contextMenu.x, window.innerWidth - bounds.width - 8))
      const top = Math.max(8, Math.min(contextMenu.y, window.innerHeight - bounds.height - 8))
      if (left !== contextMenu.x || top !== contextMenu.y) {
        setContextMenu(current => current && ({ ...current, x: left, y: top }))
      }
      menu.querySelector('[role="menuitem"]:not(:disabled)')?.focus()
    }

    function dismiss(event) {
      if (event.type === 'keydown') {
        if (event.key === 'Escape') setContextMenu(null)
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          const items = [...(contextMenuRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || [])]
          if (!items.length) return
          event.preventDefault()
          const currentIndex = items.indexOf(document.activeElement)
          const nextIndex = event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
          items[nextIndex]?.focus()
        }
        return
      }
      if (!contextMenuRef.current?.contains(event.target)) setContextMenu(null)
    }

    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', dismiss)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', dismiss)
    }
  }, [contextMenu])

  const selectHome = () => {
    const officialServer = servers.find(server => server.is_official)
    if (officialServer) {
      selectServer(officialServer)
      return
    }

    structureRequestRef.current += 1
    setSelectedServer(null)
    setSelectedChannel(null)
    setCategories([])
    setChannels([])
    setMemberIds([])
    setPage('chat')
    setServerError('')
    onScopeChange({
      page: 'chat',
      server: null,
      channel: null,
      serverId: null,
      channelId: null,
      memberIds: [],
    })
    onMobileMenuClose()
  }

  const selectServer = server => {
    setContextMenu(null)
    structureRequestRef.current += 1
    setSelectedServer(server)
    setSelectedChannel(null)
    setCategories([])
    setChannels([])
    setMemberIds([])
    setMembers([])
    setPage('overview')
    setServerError('')
    onScopeChange({
      page: 'overview',
      server,
      channel: null,
      serverId: server.id,
      channelId: null,
      memberIds: [],
    })
    onMobileMenuClose()
  }

  const selectChannel = channel => {
    setSelectedChannel(channel)
    setPage('chat')
    setServerError('')
    onScopeChange({
      page: 'chat',
      server: selectedServer,
      channel,
      serverId: selectedServer.id,
      channelId: channel.id,
      memberIds,
    })
    onMobileMenuClose()
  }

  const openDirectory = () => {
    setContextMenu(null)
    structureRequestRef.current += 1
    setPage('directory')
    setSelectedServer(null)
    setSelectedChannel(null)
    onScopeChange({
      page: 'directory',
      server: null,
      channel: null,
      serverId: null,
      channelId: null,
      memberIds: [],
    })
    onMobileMenuClose()
  }

  function openServerActionsMenu(event, server) {
    const bounds = event.currentTarget?.getBoundingClientRect?.()
    if (!bounds) return
    setContextMenu({
      server,
      x: Math.max(8, bounds.right - 276),
      y: bounds.bottom + 8,
    })
  }

  function openServerSettings(server = selectedServer, section = 'overview') {
    if (!server) return
    if (selectedServer?.id !== server.id) selectServer(server)
    setSettingsSection(section)
    setServerNotice('')
    setSettingsDraft({
      name: server.name,
      description: server.description || '',
      category: server.category || 'Other',
      visibility: server.visibility,
      discoveryEnabled: server.discovery_enabled,
    })
    setDialog('settings')
    setContextMenu(null)
    onMobileMenuClose()
  }

  function openRolesFor(server) {
    if (!server?.permissions?.includes('members.roles.manage')) return
    if (selectedServer?.id !== server.id) selectServer(server)
    setRoleDialogOpen(true)
    setContextMenu(null)
    onMobileMenuClose()
  }

  function openInvitesFor(server, mode = 'create') {
    const permission = mode === 'manage' ? 'invites.manage' : 'invites.create'
    if (!server?.permissions?.includes(permission)) return
    if (selectedServer?.id !== server.id) selectServer(server)
    setInviteDialogMode(mode)
    setContextMenu(null)
    onMobileMenuClose()
  }

  async function copyServerInvite(server) {
    setContextMenu(null)
    setServerError('')
    setServerNotice('')
    try {
      const { data: token, error } = await supabase.rpc('create_server_invite', {
        p_server_id: server.id,
        p_expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        p_max_uses: null,
      })
      if (error) throw error
      if (!token) throw new Error('The invitation was created without a link token.')
      const inviteUrl = `${window.location.origin}/invite/${token}`
      try {
        await navigator.clipboard.writeText(inviteUrl)
        setServerNotice(`A seven-day invitation for ${server.name} was copied to your clipboard.`)
      } catch {
        window.prompt('Copy this seven-day server invitation link:', inviteUrl)
        setServerNotice(`The invitation for ${server.name} was created. Copy the link from the dialog.`)
      }
    } catch (error) {
      setServerError(errorText(error))
    }
  }

  async function openServerContextAction(action, server) {
    setContextMenu(null)
    switch (action) {
      case 'open':
      case 'overview':
      case 'channels':
        selectServer(server)
        break
      case 'settings':
      case 'manage-server':
        openServerSettings(server)
        break
      case 'members':
        openServerSettings(server, 'members')
        break
      case 'roles':
        openRolesFor(server)
        break
      case 'invite':
        openInvitesFor(server, 'create')
        break
      case 'copy-invite':
        await copyServerInvite(server)
        break
      case 'manage-invites':
        openInvitesFor(server, 'manage')
        break
      case 'create-category':
        if (selectedServer?.id !== server.id) {
          selectServer(server)
          await loadStructure(server.id)
        }
        setDialog('create-category')
        break
      case 'create-channel': {
        const structure = selectedServer?.id === server.id
          ? { categories }
          : await loadStructure(server.id)
        if (selectedServer?.id !== server.id) selectServer(server)
        setChannelDraft(previous => ({
          ...previous,
          categoryId: structure.categories[0]?.id || '',
        }))
        setDialog('create-channel')
        break
      }
      case 'leave':
        if (server.role === 'owner') break
        if (selectedServer?.id !== server.id) selectServer(server)
        setLeaveAcknowledged(false)
        setDialog('leave-server')
        break
      case 'delete':
        if (server.role !== 'owner' || server.is_official !== false) break
        if (selectedServer?.id !== server.id) selectServer(server)
        setDeleteNameDraft('')
        setDeleteAcknowledged(false)
        setDialog('delete-server')
        break
      default:
        break
    }
  }

  async function createServer(event) {
    event.preventDefault()
    setBusy(true)
    setServerError('')
    try {
      const { data: serverId, error } = await supabase.rpc('create_server_with_defaults', {
        p_name: serverDraft.name.trim(),
        p_description: serverDraft.description.trim(),
        p_category: serverDraft.category.trim() || 'Other',
        p_visibility: serverDraft.visibility,
        p_discovery_enabled: serverDraft.discoveryEnabled,
      })
      if (error) throw error
      const joinedServers = await loadServers()
      const createdServer = joinedServers.find(server => server.id === serverId)
      if (!createdServer) throw new Error('The server was created, but it was not returned in your server list.')
      setDialog('')
      setServerDraft({
        name: '',
        description: '',
        category: 'Other',
        visibility: 'private',
        discoveryEnabled: false,
      })
      selectServer(createdServer)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function joinServer(server) {
    if (servers.some(joined => joined.id === server.id)) {
      const existing = servers.find(joined => joined.id === server.id)
      selectServer(existing)
      return
    }

    setBusy(true)
    setDirectoryError('')
    try {
      const { error } = await supabase
        .from('server_members')
        .insert({ server_id: server.id, user_id: userId, role: 'member' })
      if (error) throw error
      const joinedServers = await loadServers()
      const joinedServer = joinedServers.find(item => item.id === server.id)
      if (!joinedServer) throw new Error('The server membership was created, but the server could not be loaded.')
      selectServer(joinedServer)
    } catch (error) {
      setDirectoryError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function createCategory(event) {
    event.preventDefault()
    if (!selectedServer) return
    setBusy(true)
    setServerError('')
    try {
      const { error } = await supabase.from('server_categories').insert({
        server_id: selectedServer.id,
        name: categoryDraft.trim(),
        position: categories.length,
      })
      if (error) throw error
      setCategoryDraft('')
      setDialog('')
      await loadStructure(selectedServer.id)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function createChannel(event) {
    event.preventDefault()
    if (!selectedServer) return
    setBusy(true)
    setServerError('')
    try {
      const { data, error } = await supabase
        .from('server_channels')
        .insert({
          server_id: selectedServer.id,
          category_id: channelDraft.categoryId || null,
          name: channelDraft.name.trim().toLowerCase().replace(/\s+/g, '-'),
          topic: channelDraft.topic.trim(),
          channel_type: channelDraft.channelType,
          is_private: channelDraft.isPrivate,
          position: channels.length,
        })
        .select('id, server_id, category_id, name, channel_type, topic, is_private, position')
        .single()
      if (error) throw error
      setDialog('')
      setChannelDraft({
        name: '',
        topic: '',
        categoryId: '',
        channelType: 'text',
        isPrivate: false,
      })
      await loadStructure(selectedServer.id)
      selectChannel(data)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveServerSettings(event) {
    event.preventDefault()
    if (!selectedServer || !settingsDraft) return
    setBusy(true)
    setServerError('')
    try {
      const { error } = await supabase
        .from('servers')
        .update({
          name: settingsDraft.name.trim(),
          description: settingsDraft.description.trim(),
          category: settingsDraft.category.trim() || 'Other',
          visibility: settingsDraft.visibility,
          discovery_enabled: settingsDraft.visibility === 'public' && settingsDraft.discoveryEnabled,
          updated_at: new Date().toISOString(),
        })
        .eq('id', selectedServer.id)
      if (error) throw error
      const joinedServers = await loadServers()
      const updatedServer = joinedServers.find(server => server.id === selectedServer.id)
      if (!updatedServer) throw new Error('Server settings were saved, but the updated server could not be loaded.')
      setSelectedServer(updatedServer)
      setDialog('')
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function deleteServer() {
    if (!selectedServer || selectedServer.role !== 'owner' || selectedServer.is_official !== false || busy) return
    if (deleteNameDraft.trim() !== selectedServer.name || !deleteAcknowledged) {
      setServerError('Type the exact server name and confirm that you understand deletion is permanent.')
      return
    }

    const serverId = selectedServer.id
    setBusy(true)
    setServerError('')
    setServerNotice('')
    try {
      const { data: deletedServer, error } = await supabase
        .from('servers')
        .delete()
        .eq('id', serverId)
        .select('id')
        .maybeSingle()
      if (error) throw error
      if (!deletedServer) {
        throw new Error('The server was not deleted. Only its owner can delete a non-official server.')
      }

      const remainingServers = servers.filter(server => server.id !== serverId)
      setServers(remainingServers)
      setDialog('')
      setSettingsDraft(null)
      selectHome()
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveCategory(category) {
    if (!selectedServer) return
    const edit = categoryEdits[category.id] || category
    const name = String(edit.name || '').trim()
    const position = Number(edit.position)
    if (!name || name.length > 60 || !Number.isInteger(position) || position < 0) {
      setServerError('Category names must be 1–60 characters and positions must be whole numbers of 0 or more.')
      return
    }

    setBusy(true)
    setServerError('')
    setServerNotice('')
    try {
      const { error } = await supabase
        .from('server_categories')
        .update({ name, position })
        .eq('id', category.id)
        .eq('server_id', selectedServer.id)
      if (error) throw error
      await loadStructure(selectedServer.id)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function deleteCategory(category) {
    if (!selectedServer) return
    const confirmed = window.confirm(
      `Delete the "${category.name}" category? Its channels will be kept and moved to Uncategorized.`
    )
    if (!confirmed) return

    setBusy(true)
    setServerError('')
    try {
      const { error } = await supabase
        .from('server_categories')
        .delete()
        .eq('id', category.id)
        .eq('server_id', selectedServer.id)
      if (error) throw error
      await loadStructure(selectedServer.id)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveChannel(channel) {
    if (!selectedServer) return
    const edit = channelEdits[channel.id] || channel
    const name = String(edit.name || '').trim().toLowerCase().replace(/\s+/g, '-')
    const topic = String(edit.topic || '').trim()
    const position = Number(edit.position)
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(name)) {
      setServerError('Channel names must be 2–40 lowercase letters, numbers, underscores, or hyphens.')
      return
    }
    if (topic.length > 300 || !Number.isInteger(position) || position < 0) {
      setServerError('Topics must be 300 characters or fewer and positions must be whole numbers of 0 or more.')
      return
    }

    setBusy(true)
    setServerError('')
    try {
      const { error } = await supabase
        .from('server_channels')
        .update({
          name,
          topic,
          category_id: edit.categoryId || null,
          channel_type: edit.channelType,
          is_private: edit.isPrivate,
          position,
        })
        .eq('id', channel.id)
        .eq('server_id', selectedServer.id)
      if (error) throw error
      await loadStructure(selectedServer.id)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function setChannelArchived(channel, isArchived) {
    if (!selectedServer) return
    if (
      isArchived
      && !window.confirm(
        `Archive #${channel.name}? Its messages will be preserved and remain visible to server managers.`
      )
    ) return

    setBusy(true)
    setServerError('')
    try {
      const { error } = await supabase
        .from('server_channels')
        .update({ is_archived: isArchived })
        .eq('id', channel.id)
        .eq('server_id', selectedServer.id)
      if (error) throw error
      const structure = await loadStructure(selectedServer.id)
      if (isArchived && selectedChannel?.id === channel.id) {
        setSelectedChannel(null)
        setPage('overview')
        onScopeChange({
          page: 'overview',
          server: selectedServer,
          channel: null,
          serverId: selectedServer.id,
          channelId: null,
          memberIds: structure.memberIds,
        })
      }
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function addServerMember(event) {
    event.preventDefault()
    if (!selectedServer) return
    const username = memberSearchDraft.trim()
    if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) {
      setServerError('Enter an exact username with 3–24 letters, numbers, or underscores.')
      return
    }

    setBusy(true)
    setServerError('')
    setServerNotice('')
    try {
      const { data: targetProfile, error: profileError } = await supabase
        .from('profiles')
        .select('id, username')
        .ilike('username', username)
        .maybeSingle()
      if (profileError) throw profileError
      if (!targetProfile) throw new Error('No registered account has that username.')

      const { error } = await supabase.rpc('add_server_member', {
        p_server_id: selectedServer.id,
        p_user_id: targetProfile.id,
      })
      if (error) throw error
      await loadStructure(selectedServer.id)
      setMemberSearchDraft('')
      setServerNotice(`@${targetProfile.username} is now a server member.`)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function removeServerMember(member) {
    if (!selectedServer || member.role === 'owner' || member.user_id === userId) return
    const name = member.profile?.display_name || member.profile?.username || member.user_id
    if (!window.confirm(`Remove ${name} from ${selectedServer.name}?`)) return

    setBusy(true)
    setServerError('')
    try {
      const { error } = await supabase.rpc('remove_server_member', {
        p_server_id: selectedServer.id,
        p_user_id: member.user_id,
      })
      if (error) throw error
      await loadStructure(selectedServer.id)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function transferOwnership(member) {
    if (!selectedServer || selectedServer.role !== 'owner' || member.user_id === userId) return
    const targetName = member.profile?.display_name || member.profile?.username || member.user_id
    if (!window.confirm(`Transfer ownership of ${selectedServer.name} to ${targetName}? You will become an administrator.`)) return

    setBusy(true)
    setServerError('')
    setServerNotice('')
    try {
      const { error } = await supabase.rpc('transfer_server_ownership', {
        p_server_id: selectedServer.id,
        p_new_owner_id: member.user_id,
      })
      if (error) throw error
      const joinedServers = await loadServers()
      const updatedServer = joinedServers.find(server => server.id === selectedServer.id)
      if (!updatedServer) throw new Error('Ownership was transferred, but the server could not be reloaded.')
      setSelectedServer(updatedServer)
      await loadStructure(updatedServer.id)
      setServerNotice(`Ownership transferred to ${targetName}. Your role is now administrator.`)
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  function leaveServer() {
    if (!selectedServer || selectedServer.role === 'owner') return
    setLeaveAcknowledged(false)
    setDialog('leave-server')
  }

  async function confirmLeaveServer() {
    if (!selectedServer || selectedServer.role === 'owner' || !leaveAcknowledged) return
    setBusy(true)
    setServerError('')
    try {
      const { error } = await supabase.rpc('remove_server_member', {
        p_server_id: selectedServer.id,
        p_user_id: userId,
      })
      if (error) throw error
      await loadServers()
      setDialog('')
      selectHome()
    } catch (error) {
      setServerError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function retryServerStructure() {
    if (!selectedServer) return
    try {
      const structure = await loadStructure(selectedServer.id)
      onScopeChange({
        page: 'overview',
        server: selectedServer,
        channel: null,
        serverId: selectedServer.id,
        channelId: null,
        memberIds: structure.memberIds,
      })
    } catch {
      return
    }
  }

  const joinedServerIds = new Set(servers.map(server => server.id))
  const currentUserMember = members.find(member => member.user_id === userId)
  const actorRolePosition = selectedServer?.role === 'owner'
    ? Number.POSITIVE_INFINITY
    : Math.max(0, ...(currentUserMember?.roles || []).map(role => role.position))
  const scope = {
    page,
    server: selectedServer,
    channel: selectedChannel,
    serverId: selectedServer?.id || null,
    channelId: selectedChannel?.id || null,
    categories,
    channels,
    memberIds,
    members,
    joinedServerIds,
    directory,
    directoryLoading,
    directoryError,
    directorySearch,
    setDirectorySearch,
    onRetryDirectory: () => setDirectoryAttempt(attempt => attempt + 1),
    serverLoading,
    serverError,
    setServerError,
    busy,
    onSelectHome: selectHome,
    onSelectServer: selectServer,
    onSelectChannel: selectChannel,
    onOpenDirectory: openDirectory,
    onRetryStructure: retryServerStructure,
    onMobileMenuToggle,
    onJoinServer: joinServer,
    onCreateServer: () => setDialog('create-server'),
    onCreateCategory: () => setDialog('create-category'),
    onCreateChannel: () => {
      setChannelDraft(previous => ({
        ...previous,
        categoryId: categories[0]?.id || '',
      }))
      setDialog('create-channel')
    },
    onOpenSettings: () => openServerSettings(),
    onLeaveServer: leaveServer,
    onOpenRoles: () => selectedServer && openRolesFor(selectedServer),
    onOpenInvites: mode => selectedServer && openInvitesFor(selectedServer, mode),
  }
  const serverPermissions = selectedServer?.permissions || []
  const settingsNavigation = [
    {
      title: 'ESSENTIALS',
      items: [
        { id: 'overview', label: 'Overview', icon: '◇', visible: serverPermissions.includes('server.manage') },
        { id: 'identity', label: 'Server Identity', icon: '◈', visible: serverPermissions.includes('server.manage') },
        { id: 'discovery', label: 'Discovery', icon: '⌕', visible: serverPermissions.includes('server.manage') },
      ],
    },
    {
      title: 'PEOPLE',
      items: [
        { id: 'roles', label: 'Roles', icon: '◆', visible: serverPermissions.includes('members.roles.manage') },
        { id: 'members', label: 'Members', icon: '♙', visible: serverPermissions.includes('members.manage') || serverPermissions.includes('members.roles.manage') },
        { id: 'invites', label: 'Invites', icon: '✉', visible: serverPermissions.includes('invites.create') || serverPermissions.includes('invites.manage') },
      ],
    },
    {
      title: 'CHANNELS',
      items: [
        { id: 'channels', label: 'Channels & Categories', icon: '#', visible: serverPermissions.includes('channels.manage') },
      ],
    },
    {
      title: 'SERVER',
      items: [
        {
          id: 'danger',
          label: 'Danger Zone',
          icon: '⌫',
          visible: selectedServer?.role === 'owner' && selectedServer?.is_official === false,
        },
      ],
    },
  ].map(group => ({ ...group, items: group.items.filter(item => item.visible) }))
    .filter(group => group.items.length > 0)
  const activeSettingsTitle = settingsNavigation
    .flatMap(group => group.items)
    .find(item => item.id === settingsSection)?.label || 'Overview'

  return (
    <ServerWorkspaceContext.Provider value={scope}>
      <>
      {contextMenu && (
        <nav
          ref={contextMenuRef}
          className="server-context-menu"
          role="menu"
          aria-label={`${contextMenu.server.name} server actions`}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault()
              setContextMenu(null)
            }
          }}
        >
          <div className="server-context-heading">{contextMenu.server.name}</div>
          <div className="server-context-group" aria-label="Server navigation">
            <button type="button" role="menuitem" onClick={() => openServerContextAction('open', contextMenu.server)}><span>↗</span>Open Server</button>
            <button type="button" role="menuitem" onClick={() => openServerContextAction('overview', contextMenu.server)}><span>◇</span>Server Overview / Discovery</button>
            {contextMenu.server.permissions?.includes('server.manage') && (
              <button type="button" role="menuitem" onClick={() => openServerContextAction('settings', contextMenu.server)}><span>⚙</span>Server Settings</button>
            )}
            {contextMenu.server.permissions?.includes('members.roles.manage') && (
              <button type="button" role="menuitem" onClick={() => openServerContextAction('roles', contextMenu.server)}><span>◆</span>Server Roles</button>
            )}
            {contextMenu.server.permissions?.includes('members.manage') && (
              <button type="button" role="menuitem" onClick={() => openServerContextAction('members', contextMenu.server)}><span>♙</span>Manage Members</button>
            )}
            <button type="button" role="menuitem" onClick={() => openServerContextAction('channels', contextMenu.server)}><span>#</span>View Channels</button>
          </div>
          {(contextMenu.server.permissions?.includes('invites.create')
            || contextMenu.server.permissions?.includes('invites.manage')) && (
            <div className="server-context-group" aria-label="Invitations">
              {contextMenu.server.permissions?.includes('invites.create') && (
                <>
                  <button type="button" role="menuitem" onClick={() => openServerContextAction('invite', contextMenu.server)}><span>✉</span>Invite People</button>
                  <button type="button" role="menuitem" onClick={() => openServerContextAction('copy-invite', contextMenu.server)}><span>⧉</span>Copy Server Invite Link</button>
                </>
              )}
              {contextMenu.server.permissions?.includes('invites.manage') && (
                <button type="button" role="menuitem" onClick={() => openServerContextAction('manage-invites', contextMenu.server)}><span>☷</span>Manage Invites</button>
              )}
            </div>
          )}
          {(contextMenu.server.permissions?.includes('channels.manage')
            || contextMenu.server.permissions?.includes('server.manage')
            || contextMenu.server.role !== 'owner'
            || (contextMenu.server.role === 'owner' && contextMenu.server.is_official === false)) && (
            <div className="server-context-group" aria-label="Server management">
              {contextMenu.server.permissions?.includes('channels.manage') && (
                <>
                  <button type="button" role="menuitem" onClick={() => openServerContextAction('create-channel', contextMenu.server)}><span>＋</span>Create Channel</button>
                  <button type="button" role="menuitem" onClick={() => openServerContextAction('create-category', contextMenu.server)}><span>▤</span>Create Category</button>
                </>
              )}
              {contextMenu.server.permissions?.includes('server.manage') && (
                <button type="button" role="menuitem" onClick={() => openServerContextAction('manage-server', contextMenu.server)}><span>⚙</span>Manage Server</button>
              )}
              {contextMenu.server.role !== 'owner' && (
                <button className="context-menu-danger" type="button" role="menuitem" onClick={() => openServerContextAction('leave', contextMenu.server)}><span>⇥</span>Leave Server</button>
              )}
              {contextMenu.server.role === 'owner' && contextMenu.server.is_official === false && (
                <button className="context-menu-danger" type="button" role="menuitem" onClick={() => openServerContextAction('delete', contextMenu.server)}><span>⌫</span>Delete Server</button>
              )}
            </div>
          )}
        </nav>
      )}
      <aside className="servers" aria-label="Servers">
        <div className="logo" aria-hidden="true">M</div>
        <button
          className={`server${selectedServer?.is_official || (!selectedServer && page === 'chat') ? ' active' : ''}`}
          type="button"
          aria-label="Official Modular server: general chat"
          aria-current={selectedServer?.is_official || (!selectedServer && page === 'chat') ? 'page' : undefined}
          onClick={selectHome}
        >
          M
        </button>
        <div className="server-separator" />
        <div className="server-list" aria-label="Your servers">
          {servers.filter(server => !server.is_official).map(server => (
            <button
              className={`server${selectedServer?.id === server.id ? ' active' : ''}`}
              key={server.id}
              type="button"
              aria-label={server.name}
              aria-current={selectedServer?.id === server.id ? 'page' : undefined}
              title={server.name}
              onClick={() => selectServer(server)}
            >
              {displayInitial(server.name)}
            </button>
          ))}
        </div>
        <button
          className="server server-action"
          type="button"
          aria-label="Create a server"
          title="Create a server"
          onClick={() => setDialog('create-server')}
        >
          +
        </button>
        <button
          className={`server server-action${page === 'directory' ? ' active' : ''}`}
          type="button"
          aria-label="Discover public servers"
          title="Discover public servers"
          onClick={openDirectory}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.8" cy="10.8" r="6.3" />
            <path d="m15.4 15.4 4.2 4.2M10.8 7.7l1.5 3.1-3.1 1.5" />
          </svg>
        </button>
        <button
          className="server server-action bug-reports-rail-button"
          type="button"
          aria-label="Bug reports"
          title="Bug reports"
          onClick={onOpenBugReports}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 8.5a4 4 0 0 1 4 4v3a4 4 0 0 1-8 0v-3a4 4 0 0 1 4-4Z" />
            <path d="M9.5 8.5 8 6.7M14.5 8.5 16 6.7M12 5v3.5M5 11h3M16 11h3M5 16h3M16 16h3M9 19l-1 1.5M15 19l1 1.5" />
          </svg>
        </button>
      </aside>

      {mobileMenuOpen && (
        <button
          className="mobile-menu-overlay"
          type="button"
          aria-label="Close community menu"
          onClick={onMobileMenuClose}
        />
      )}

      <aside className="channels" id="community-menu">
        <div className="workspace-heading">
          <div className="workspace-title">
            <h2>{selectedServer?.name || 'Modular'}</h2>
            <p className="server-label">
              {selectedServer?.is_official
                ? 'OFFICIAL MODULAR SERVER'
                : selectedServer
                  ? selectedServer.category
                  : 'OFFICIAL MODULAR SERVER'}
            </p>
          </div>
          {selectedServer && (
            <button
              className="workspace-menu-button"
              type="button"
              aria-label={`Server actions for ${selectedServer.name}`}
              title="Server actions"
              disabled={busy}
              onClick={event => openServerActionsMenu(event, selectedServer)}
            >
              ···
            </button>
          )}
        </div>

        <div className="mobile-server-switcher" aria-label="Switch server">
          <div className="mobile-server-row">
            <button
              type="button"
              className={!selectedServer && page === 'chat' ? 'selected' : ''}
              onClick={selectHome}
            >
              <span className="mobile-server-mark">M</span>
              <span>Official Modular server</span>
            </button>
          </div>
          {servers.filter(server => !server.is_official).map(server => (
            <div className="mobile-server-row" key={server.id}>
              <button
                type="button"
                className={selectedServer?.id === server.id ? 'selected' : ''}
                onClick={() => selectServer(server)}
              >
                <span className="mobile-server-mark">{displayInitial(server.name)}</span>
                <span>{server.name}</span>
              </button>
            </div>
          ))}
          <button type="button" onClick={openDirectory}>
            <span className="mobile-server-mark">⌕</span>
            <span>Discover servers</span>
          </button>
          <button type="button" onClick={onOpenBugReports}>
            <span className="mobile-server-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M12 8.5a4 4 0 0 1 4 4v3a4 4 0 0 1-8 0v-3a4 4 0 0 1 4-4Z" />
                <path d="M9.5 8.5 8 6.7M14.5 8.5 16 6.7M12 5v3.5M5 11h3M16 11h3M5 16h3M16 16h3M9 19l-1 1.5M15 19l1 1.5" />
              </svg>
            </span>
            <span>Bug reports</span>
          </button>
          <button type="button" onClick={() => setDialog('create-server')}>
            <span className="mobile-server-mark">+</span>
            <span>Create a server</span>
          </button>
        </div>

        <div className="channel-list">
          {!selectedServer ? (
            <>
              <p className="category">CHANNELS</p>
              <button
                className={`channel${page === 'chat' ? ' selected' : ''}`}
                type="button"
                onClick={selectHome}
              >
                <span aria-hidden="true">#</span>
                <span>general</span>
              </button>
            </>
          ) : (
            <>
              <button
                className={`channel server-home-link${page === 'overview' ? ' selected' : ''}`}
                type="button"
                onClick={() => {
                  setPage('overview')
                  setSelectedChannel(null)
                  onScopeChange({
                    page: 'overview',
                    server: selectedServer,
                    channel: null,
                    serverId: selectedServer.id,
                    channelId: null,
                    memberIds,
                  })
                }}
              >
                <span aria-hidden="true">◇</span>
                <span>Server home</span>
              </button>
              <div className="channel-tools">
                <span className="category">CHANNELS</span>
                {selectedServer.permissions?.includes('channels.manage') && (
                  <div className="channel-tool-buttons">
                    <button
                      type="button"
                      aria-label="Create category"
                      title="Create category"
                      onClick={scope.onCreateCategory}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      aria-label="Create channel"
                      title="Create channel"
                      onClick={scope.onCreateChannel}
                    >
                      #
                    </button>
                  </div>
                )}
              </div>
              {serverLoading && <p className="sidebar-hint">Loading channels...</p>}
              {!serverLoading && categories.map(category => {
                const categoryChannels = channels
                  .filter(channel => channel.category_id === category.id && !channel.is_archived)
                  .sort((first, second) => first.position - second.position)
                return (
                  <div className="server-category-group" key={category.id}>
                    <p className="category">{category.name}</p>
                    {categoryChannels.map(channel => (
                      <button
                        className={`channel${selectedChannel?.id === channel.id ? ' selected' : ''}`}
                        key={channel.id}
                        type="button"
                        onClick={() => selectChannel(channel)}
                      >
                        <span aria-hidden="true">{channel.is_private ? '⌑' : '#'}</span>
                        <span>{channel.name}</span>
                      </button>
                    ))}
                  </div>
                )
              })}
              {!serverLoading && channels.some(channel => !channel.category_id && !channel.is_archived) && (
                <div className="server-category-group">
                  <p className="category">UNCATEGORIZED</p>
                  {channels.filter(channel => !channel.category_id && !channel.is_archived).map(channel => (
                    <button
                      className={`channel${selectedChannel?.id === channel.id ? ' selected' : ''}`}
                      key={channel.id}
                      type="button"
                      onClick={() => selectChannel(channel)}
                    >
                      <span aria-hidden="true">{channel.is_private ? '⌑' : '#'}</span>
                      <span>{channel.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {selectedServer.role !== 'owner' && (
                <button className="leave-server-button" type="button" onClick={leaveServer} disabled={busy}>
                  Leave server
                </button>
              )}
            </>
          )}
          {serverError && <p className="sidebar-error" role="alert">{serverError}</p>}
          {serverNotice && <p className="sidebar-notice" role="status">{serverNotice}</p>}
        </div>

        {footer}
      </aside>

      {children}

      {dialog && (
        <div className={`modal-backdrop${dialog === 'settings' ? ' server-settings-backdrop' : ''}`} onMouseDown={event => {
          if (event.target === event.currentTarget && !busy) setDialog('')
        }}>
          <section className={`profile-dialog workspace-dialog${dialog === 'settings' ? ' server-settings-dialog' : ''}`} role="dialog" aria-modal="true">
            {dialog === 'settings' && selectedServer && (
              <aside className="server-settings-sidebar">
                <div className="server-settings-identity">
                  <span className="server-settings-mark">{displayInitial(selectedServer.name)}</span>
                  <span>
                    <strong>{selectedServer.name}</strong>
                    <small>SERVER SETTINGS</small>
                  </span>
                </div>
                <button className="server-settings-back" type="button" onClick={() => setDialog('')}>
                  <span aria-hidden="true">←</span>
                  Back to server
                </button>
                <nav className="server-settings-navigation" aria-label="Server settings sections">
                  {settingsNavigation.map(group => (
                    <div className="server-settings-nav-group" key={group.title}>
                      <p>{group.title}</p>
                      {group.items.map(item => (
                        <button
                          className={settingsSection === item.id ? 'active' : ''}
                          type="button"
                          key={item.id}
                          aria-current={settingsSection === item.id ? 'page' : undefined}
                          onClick={() => setSettingsSection(item.id)}
                        >
                          <span aria-hidden="true">{item.icon}</span>
                          {item.label}
                        </button>
                      ))}
                    </div>
                  ))}
                </nav>
                <div className="server-settings-current-role">
                  <span className="server-settings-role-dot" />
                  {selectedServer.role === 'owner'
                    ? 'Server owner'
                    : selectedServer.role === 'admin'
                      ? 'Administrator'
                      : selectedServer.role === 'moderator' ? 'Moderator' : 'Member'}
                </div>
              </aside>
            )}
            <main className={dialog === 'settings' ? 'server-settings-main' : 'workspace-dialog-main'}>
            <div className={`dialog-heading${dialog === 'settings' ? ' server-settings-header' : ''}`}>
              <div>
                {dialog === 'settings' && (
                  <div className="server-settings-breadcrumb">
                    <span>Server Settings</span>
                    <span aria-hidden="true">›</span>
                    <strong>{activeSettingsTitle}</strong>
                  </div>
                )}
                <h2>
                  {dialog === 'settings' ? activeSettingsTitle
                    : dialog === 'create-server' ? 'Create a server'
                    : dialog === 'create-channel' ? 'Create a channel'
                      : dialog === 'create-category' ? 'Create a category'
                        : dialog === 'delete-server' ? 'Permanently delete server'
                          : dialog === 'leave-server' ? 'Leave server'
                        : ''}
                </h2>
                <p>
                  {dialog === 'settings' ? `${selectedServer?.name || 'Server'} · Configure this server and manage its members.`
                    : dialog === 'create-server' ? 'Start a space for your community.'
                    : dialog === 'create-channel' ? 'Give your channel a name and a home.'
                      : dialog === 'create-category' ? 'Group related channels together.'
                        : dialog === 'delete-server' ? 'This action cannot be undone.'
                          : dialog === 'leave-server' ? 'You will lose access to this server’s channels and private content.'
                            : ''}
                </p>
              </div>
              <button className="icon-button" type="button" aria-label="Close dialog" onClick={() => setDialog('')} disabled={busy}>×</button>
            </div>

            {dialog === 'create-server' && (
              <form className="profile-form" onSubmit={createServer}>
                <label>
                  Server name
                  <input value={serverDraft.name} onChange={event => setServerDraft(previous => ({ ...previous, name: event.target.value }))} maxLength={80} minLength={2} required disabled={busy} />
                </label>
                <label>
                  Description
                  <textarea value={serverDraft.description} onChange={event => setServerDraft(previous => ({ ...previous, description: event.target.value }))} maxLength={500} rows={3} disabled={busy} />
                </label>
                <label>
                  Category
                  <input value={serverDraft.category} onChange={event => setServerDraft(previous => ({ ...previous, category: event.target.value }))} maxLength={48} required disabled={busy} />
                </label>
                <label>
                  Visibility
                  <select value={serverDraft.visibility} onChange={event => setServerDraft(previous => ({ ...previous, visibility: event.target.value, discoveryEnabled: event.target.value === 'public' && previous.discoveryEnabled }))} disabled={busy}>
                    <option value="private">Private — invitation required</option>
                    <option value="public">Public — anyone can join</option>
                  </select>
                </label>
                {serverDraft.visibility === 'public' && (
                  <label className="checkbox-field">
                    <input type="checkbox" checked={serverDraft.discoveryEnabled} onChange={event => setServerDraft(previous => ({ ...previous, discoveryEnabled: event.target.checked }))} disabled={busy} />
                    List this server in public discovery
                  </label>
                )}
                {serverError && <p className="dialog-error" role="alert">{serverError}</p>}
                <div className="dialog-actions">
                  <button className="secondary-button" type="button" onClick={() => setDialog('')} disabled={busy}>Cancel</button>
                  <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Creating...' : 'Create server'}</button>
                </div>
              </form>
            )}

            {dialog === 'create-category' && (
              <form className="profile-form" onSubmit={createCategory}>
                <label>
                  Category name
                  <input value={categoryDraft} onChange={event => setCategoryDraft(event.target.value)} maxLength={60} required disabled={busy} />
                </label>
                {serverError && <p className="dialog-error" role="alert">{serverError}</p>}
                <div className="dialog-actions">
                  <button className="secondary-button" type="button" onClick={() => setDialog('')} disabled={busy}>Cancel</button>
                  <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Creating...' : 'Create category'}</button>
                </div>
              </form>
            )}

            {dialog === 'create-channel' && (
              <form className="profile-form" onSubmit={createChannel}>
                <label>
                  Channel name
                  <input value={channelDraft.name} onChange={event => setChannelDraft(previous => ({ ...previous, name: event.target.value }))} maxLength={40} minLength={2} pattern="[A-Za-z0-9][A-Za-z0-9 _-]{1,39}" required disabled={busy} />
                </label>
                <label>
                  Category
                  <select value={channelDraft.categoryId} onChange={event => setChannelDraft(previous => ({ ...previous, categoryId: event.target.value }))} disabled={busy}>
                    <option value="">Uncategorized</option>
                    {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
                  </select>
                </label>
                <label>
                  Topic
                  <input value={channelDraft.topic} onChange={event => setChannelDraft(previous => ({ ...previous, topic: event.target.value }))} maxLength={300} disabled={busy} />
                </label>
                <label>
                  Type
                  <select value={channelDraft.channelType} onChange={event => setChannelDraft(previous => ({ ...previous, channelType: event.target.value }))} disabled={busy}>
                    <option value="text">Text</option>
                    <option value="announcement">Announcements</option>
                  </select>
                </label>
                <label className="checkbox-field">
                  <input type="checkbox" checked={channelDraft.isPrivate} onChange={event => setChannelDraft(previous => ({ ...previous, isPrivate: event.target.checked }))} disabled={busy} />
                  Private channel (server managers only until members are added)
                </label>
                {serverError && <p className="dialog-error" role="alert">{serverError}</p>}
                <div className="dialog-actions">
                  <button className="secondary-button" type="button" onClick={() => setDialog('')} disabled={busy}>Cancel</button>
                  <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Creating...' : 'Create channel'}</button>
                </div>
              </form>
            )}

            {dialog === 'delete-server' && selectedServer && (
              <form className="profile-form server-delete-confirmation" onSubmit={event => {
                event.preventDefault()
                deleteServer()
              }}>
                <p className="delete-warning">
                  Permanently deleting <strong>{selectedServer.name}</strong> also removes its channels, memberships, invitations, roles, and messages.
                </p>
                <label>
                  Type <strong>{selectedServer.name}</strong> to confirm
                  <input value={deleteNameDraft} onChange={event => setDeleteNameDraft(event.target.value)} autoComplete="off" required disabled={busy} />
                </label>
                <label className="checkbox-field">
                  <input type="checkbox" checked={deleteAcknowledged} onChange={event => setDeleteAcknowledged(event.target.checked)} disabled={busy} />
                  I understand that this server and its data will be permanently deleted.
                </label>
                {serverError && <p className="dialog-error" role="alert">{serverError}</p>}
                <div className="dialog-actions">
                  <button className="secondary-button" type="button" onClick={() => setDialog('')} disabled={busy}>Cancel</button>
                  <button className="primary-button destructive-button" type="submit" disabled={busy || deleteNameDraft.trim() !== selectedServer.name || !deleteAcknowledged}>
                    {busy ? 'Deleting...' : 'Delete server permanently'}
                  </button>
                </div>
              </form>
            )}

            {dialog === 'leave-server' && selectedServer && (
              <form className="profile-form" onSubmit={event => {
                event.preventDefault()
                confirmLeaveServer()
              }}>
                <p>Leave <strong>{selectedServer.name}</strong>? Your membership will be removed. You can rejoin later only if the server is public or you receive another valid invite.</p>
                <label className="checkbox-field">
                  <input type="checkbox" checked={leaveAcknowledged} onChange={event => setLeaveAcknowledged(event.target.checked)} disabled={busy} />
                  I understand I will lose access to this server.
                </label>
                {serverError && <p className="dialog-error" role="alert">{serverError}</p>}
                <div className="dialog-actions">
                  <button className="secondary-button" type="button" onClick={() => setDialog('')} disabled={busy}>Stay in server</button>
                  <button className="primary-button destructive-button" type="submit" disabled={busy || !leaveAcknowledged}>
                    {busy ? 'Leaving...' : 'Leave server'}
                  </button>
                </div>
              </form>
            )}

            {dialog === 'settings' && settingsDraft && selectedServer.permissions?.includes('server.manage') && (
              <form className="profile-form server-settings-form" onSubmit={saveServerSettings}>
                <h3 id="server-management-overview">Overview</h3>
                <p>Set the public details and visibility for this community.</p>
                <label id="server-management-identity">
                  Server name
                  <input value={settingsDraft.name} onChange={event => setSettingsDraft(previous => ({ ...previous, name: event.target.value }))} maxLength={80} minLength={2} required disabled={busy} />
                </label>
                <label>
                  Description
                  <textarea value={settingsDraft.description} onChange={event => setSettingsDraft(previous => ({ ...previous, description: event.target.value }))} maxLength={500} rows={3} disabled={busy} />
                </label>
                <label>
                  Category
                  <input value={settingsDraft.category} onChange={event => setSettingsDraft(previous => ({ ...previous, category: event.target.value }))} maxLength={48} required disabled={busy} />
                </label>
                <label id="server-management-discovery">
                  Visibility
                  <select value={settingsDraft.visibility} onChange={event => setSettingsDraft(previous => ({ ...previous, visibility: event.target.value, discoveryEnabled: event.target.value === 'public' && previous.discoveryEnabled }))} disabled={busy}>
                    <option value="private">Private</option>
                    <option value="public">Public</option>
                  </select>
                </label>
                {settingsDraft.visibility === 'public' && (
                  <label className="checkbox-field">
                    <input type="checkbox" checked={settingsDraft.discoveryEnabled} onChange={event => setSettingsDraft(previous => ({ ...previous, discoveryEnabled: event.target.checked }))} disabled={busy} />
                    List in public discovery
                  </label>
                )}
                {serverError && <p className="dialog-error" role="alert">{serverError}</p>}
                <div className="dialog-actions">
                  <button className="secondary-button" type="button" onClick={() => setDialog('')} disabled={busy}>Cancel</button>
                  <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving...' : 'Save settings'}</button>
                </div>
              </form>
            )}

            {dialog === 'settings' && settingsDraft && selectedServer.permissions?.includes('server.manage') && serverNotice && (
              <p className="dialog-notice" role="status">{serverNotice}</p>
            )}

            {dialog === 'settings' && settingsDraft && (
              <div className="server-management-sections">
                {(selectedServer.permissions?.includes('members.manage')
                  || selectedServer.permissions?.includes('members.roles.manage')) && (
                  <section className="server-management-section" id="server-management-members">
                    <h3>Members and roles</h3>
                    <p>Only the current owner can transfer ownership. Owner membership cannot be removed or demoted.</p>
                    <div className="member-management-actions">
                      {selectedServer.permissions?.includes('members.manage') && (
                        <form className="member-add-form" onSubmit={addServerMember}>
                          <input
                            value={memberSearchDraft}
                            onChange={event => setMemberSearchDraft(event.target.value)}
                            minLength={3}
                            maxLength={24}
                            pattern="[A-Za-z0-9_]{3,24}"
                            placeholder="Exact Modular username"
                            aria-label="Username of member to add"
                            required
                            disabled={busy}
                          />
                          <button className="secondary-button" type="submit" disabled={busy}>
                            {busy ? 'Working...' : 'Add member'}
                          </button>
                        </form>
                      )}
                    </div>
                    <div className="server-management-list">
                      {members.map(member => {
                        const displayName = member.profile?.display_name
                          || member.profile?.username
                          || member.user_id
                        return (
                          <div className="server-management-row" key={member.user_id}>
                            <span className="server-management-identity">
                              <strong>{displayName}</strong>
                              <small>{member.profile?.username ? `@${member.profile.username}` : member.user_id}</small>
                            </span>
                            <span className="member-role-badges">
                              {member.role === 'owner' && <span className="member-role-badge owner-role-badge">Owner</span>}
                              {member.roles?.map(role => (
                                <span className="member-role-badge" key={role.id} style={{ '--member-role-color': role.color }}>
                                  {role.name}
                                </span>
                              ))}
                            </span>
                            {selectedServer.role === 'owner' && member.role !== 'owner' && (
                              <button
                                className="text-button"
                                type="button"
                                onClick={() => transferOwnership(member)}
                                disabled={busy}
                              >
                                Transfer
                              </button>
                            )}
                            {selectedServer.permissions?.includes('members.manage')
                              && member.role !== 'owner'
                              && member.user_id !== userId
                              && actorRolePosition > Math.max(0, ...(member.roles || []).map(role => role.position)) && (
                              <button
                                className="text-button member-remove-action"
                                type="button"
                                onClick={() => removeServerMember(member)}
                                disabled={busy}
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </section>
                )}

                {selectedServer.permissions?.includes('channels.manage') && (
                <section className="server-management-section" id="server-management-channels">
                  <h3>Categories and channels</h3>
                  <p>Changing a position reorders items. Archiving hides a channel from members but preserves its messages.</p>
                  <div className="server-management-list">
                    {categories.map(category => {
                      const edit = categoryEdits[category.id] || category
                      return (
                        <div className="server-management-row server-category-management-row" key={category.id}>
                          <input
                            aria-label={`Category name for ${category.name}`}
                            value={edit.name}
                            maxLength={60}
                            onChange={event => setCategoryEdits(previous => ({
                              ...previous,
                              [category.id]: { ...edit, name: event.target.value },
                            }))}
                            disabled={busy}
                          />
                          <input
                            aria-label={`Category order for ${category.name}`}
                            type="number"
                            min="0"
                            step="1"
                            value={edit.position}
                            onChange={event => setCategoryEdits(previous => ({
                              ...previous,
                              [category.id]: { ...edit, position: event.target.value },
                            }))}
                            disabled={busy}
                          />
                          <button className="text-button" type="button" onClick={() => saveCategory(category)} disabled={busy}>
                            Save
                          </button>
                          <button className="text-button member-remove-action" type="button" onClick={() => deleteCategory(category)} disabled={busy}>
                            Delete
                          </button>
                        </div>
                      )
                    })}
                    {channels.map(channel => {
                      const edit = channelEdits[channel.id] || channel
                      return (
                        <div className="server-management-row server-channel-management-row" key={channel.id}>
                          <input
                            aria-label={`Channel name for ${channel.name}`}
                            value={edit.name}
                            maxLength={40}
                            onChange={event => setChannelEdits(previous => ({
                              ...previous,
                              [channel.id]: { ...edit, name: event.target.value },
                            }))}
                            disabled={busy}
                          />
                          <input
                            aria-label={`Topic for ${channel.name}`}
                            value={edit.topic}
                            maxLength={300}
                            onChange={event => setChannelEdits(previous => ({
                              ...previous,
                              [channel.id]: { ...edit, topic: event.target.value },
                            }))}
                            disabled={busy}
                          />
                          <input
                            aria-label={`Channel order for ${channel.name}`}
                            type="number"
                            min="0"
                            step="1"
                            value={edit.position}
                            onChange={event => setChannelEdits(previous => ({
                              ...previous,
                              [channel.id]: { ...edit, position: event.target.value },
                            }))}
                            disabled={busy}
                          />
                          <select
                            aria-label={`Category for ${channel.name}`}
                            value={edit.categoryId}
                            onChange={event => setChannelEdits(previous => ({
                              ...previous,
                              [channel.id]: { ...edit, categoryId: event.target.value },
                            }))}
                            disabled={busy}
                          >
                            <option value="">Uncategorized</option>
                            {categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                          </select>
                          <select
                            aria-label={`Channel type for ${channel.name}`}
                            value={edit.channelType}
                            onChange={event => setChannelEdits(previous => ({
                              ...previous,
                              [channel.id]: { ...edit, channelType: event.target.value },
                            }))}
                            disabled={busy}
                          >
                            <option value="text">Text</option>
                            <option value="announcement">Announcements</option>
                          </select>
                          <label className="server-channel-private-toggle">
                            <input
                              type="checkbox"
                              checked={edit.isPrivate}
                              onChange={event => setChannelEdits(previous => ({
                                ...previous,
                                [channel.id]: { ...edit, isPrivate: event.target.checked },
                              }))}
                              disabled={busy}
                            />
                            Private
                          </label>
                          <button className="text-button" type="button" onClick={() => saveChannel(channel)} disabled={busy}>
                            Save
                          </button>
                          <button
                            className={`text-button${channel.is_archived ? '' : ' member-remove-action'}`}
                            type="button"
                            onClick={() => setChannelArchived(channel, !channel.is_archived)}
                            disabled={busy}
                          >
                            {channel.is_archived ? 'Restore' : 'Archive'}
                          </button>
                          {channel.is_archived && (
                            <button
                              className="text-button"
                              type="button"
                              onClick={() => {
                                setDialog('')
                                selectChannel(channel)
                              }}
                              disabled={busy}
                            >
                              View history
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  {channels.some(channel => channel.is_archived) && (
                    <p className="server-management-hint">Archived channels remain available to server managers for message history.</p>
                  )}
                </section>
                )}
              </div>
            )}

            {dialog === 'settings' && settingsDraft && (
              <div className="server-settings-action-sections">
                {selectedServer.permissions?.includes('members.roles.manage') && (
                  <section className="server-management-section server-settings-action-card" id="server-management-roles">
                    <div>
                      <p className="page-eyebrow">PEOPLE</p>
                      <h3>Roles</h3>
                      <p>Create roles, set permissions, and control the server hierarchy.</p>
                    </div>
                    <button className="secondary-button" type="button" onClick={() => setRoleDialogOpen(true)} disabled={busy}>
                      Manage roles
                    </button>
                  </section>
                )}
                {(selectedServer.permissions?.includes('invites.create')
                  || selectedServer.permissions?.includes('invites.manage')) && (
                  <section className="server-management-section server-settings-action-card" id="server-management-invites">
                    <div>
                      <p className="page-eyebrow">PEOPLE</p>
                      <h3>Invites</h3>
                      <p>Create secure server links, choose limits, and revoke active invitations.</p>
                    </div>
                    <div className="server-settings-card-actions">
                      {selectedServer.permissions?.includes('invites.create') && (
                        <button className="secondary-button" type="button" onClick={() => openInvitesFor(selectedServer, 'create')} disabled={busy}>
                          Create invite
                        </button>
                      )}
                      {selectedServer.permissions?.includes('invites.manage') && (
                        <button className="secondary-button" type="button" onClick={() => openInvitesFor(selectedServer, 'manage')} disabled={busy}>
                          Manage invites
                        </button>
                      )}
                    </div>
                  </section>
                )}
              </div>
            )}

            {dialog === 'settings' && settingsDraft
              && selectedServer.role === 'owner'
              && selectedServer.is_official === false && (
                <section className="server-management-section server-danger-zone" id="server-management-danger">
                  <div>
                    <h3>Delete server</h3>
                    <p>Permanently delete this server, including its channels, memberships, invitations, roles, and messages.</p>
                  </div>
                  <button
                    className="text-button member-remove-action"
                    type="button"
                    onClick={() => {
                      setDeleteNameDraft('')
                      setDeleteAcknowledged(false)
                      setDialog('delete-server')
                    }}
                    disabled={busy}
                  >
                    Delete server
                  </button>
                </section>
              )}
            </main>
          </section>
        </div>
      )}
      {roleDialogOpen && selectedServer && (
        <ServerRolesCenter
          server={selectedServer}
          userId={userId}
          members={members}
          onClose={() => setRoleDialogOpen(false)}
          onChanged={async () => {
            try {
              const [nextServers] = await Promise.all([
                loadServers(),
                loadStructure(selectedServer.id),
              ])
              const updated = nextServers.find(server => server.id === selectedServer.id)
              if (updated) setSelectedServer(updated)
            } catch (error) {
              setServerError(errorText(error))
            }
          }}
        />
      )}
      {inviteDialogMode && selectedServer && (
        <ServerInvitesCenter
          server={selectedServer}
          initialMode={inviteDialogMode}
          onClose={() => setInviteDialogMode('')}
        />
      )}
      </>
    </ServerWorkspaceContext.Provider>
  )
}

export function ServerOverviewPage({ scope }) {
  const { server, categories, channels, serverLoading, serverError, busy, onSelectChannel } = scope
  if (!server) return null

  return (
    <main className="community-page">
      <button className="page-mobile-menu" type="button" onClick={scope.onMobileMenuToggle}>
        <span aria-hidden="true">☰</span>
        Community menu
      </button>
      <header className="community-page-header">
        <span className="community-page-mark">{displayInitial(server.name)}</span>
        <div>
          <p className="page-eyebrow">{server.category} · {server.visibility}</p>
          <h1>{server.name}</h1>
          <p>{server.description || 'A community space on Modular.'}</p>
        </div>
        <div className="community-page-actions">
          {server.permissions?.includes('server.manage') && (
            <button className="secondary-button" type="button" onClick={scope.onOpenSettings}>Server settings</button>
          )}
          {server.role !== 'owner' && (
            <button className="secondary-button" type="button" onClick={scope.onLeaveServer} disabled={busy}>Leave server</button>
          )}
        </div>
      </header>
      {serverError && (
        <p className="chat-error" role="alert">
          {serverError}
          <button className="text-button" type="button" onClick={scope.onRetryStructure}>Retry loading channels</button>
        </p>
      )}
      {serverLoading ? (
        <div className="message-loading"><span className="loading-spinner" aria-hidden="true" />Loading server channels...</div>
      ) : (
        <section className="community-section">
          <div className="community-section-heading">
            <div>
              <p className="page-eyebrow">GET STARTED</p>
              <h2>Explore this server</h2>
            </div>
            <span className="community-member-count">{scope.memberIds.length} {scope.memberIds.length === 1 ? 'member' : 'members'}</span>
          </div>
          {categories.map(category => {
            const categoryChannels = channels.filter(
              channel => channel.category_id === category.id && !channel.is_archived
            )
            return (
              <div className="overview-category" key={category.id}>
                <h3>{category.name}</h3>
                <div className="overview-channel-list">
                  {categoryChannels.map(channel => (
                    <button
                      className="overview-channel"
                      key={channel.id}
                      type="button"
                      onClick={() => onSelectChannel(channel)}
                    >
                      <span className="overview-channel-mark">{channel.is_private ? '⌑' : '#'}</span>
                      <span>
                        <strong>{channel.name}</strong>
                        <small>{channel.topic || (channel.channel_type === 'announcement' ? 'Announcements' : 'A place to chat')}</small>
                      </span>
                      <span aria-hidden="true">→</span>
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
          {channels.some(channel => !channel.category_id && !channel.is_archived) && (
            <div className="overview-category">
              <h3>Uncategorized</h3>
              <div className="overview-channel-list">
                {channels.filter(channel => !channel.category_id && !channel.is_archived).map(channel => (
                  <button className="overview-channel" key={channel.id} type="button" onClick={() => onSelectChannel(channel)}>
                    <span className="overview-channel-mark">{channel.is_private ? '⌑' : '#'}</span>
                    <span><strong>{channel.name}</strong><small>{channel.topic || 'A place to chat'}</small></span>
                    <span aria-hidden="true">→</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {channels.length === 0 && !serverError && <p className="server-empty-state">There are no channels available in this server yet.</p>}
        </section>
      )}
    </main>
  )
}

export function ServerDirectoryPage({ scope }) {
  const filteredServers = scope.directory.filter(server => {
    const query = scope.directorySearch.trim().toLowerCase()
    return !query
      || server.name.toLowerCase().includes(query)
      || server.description.toLowerCase().includes(query)
      || server.category.toLowerCase().includes(query)
  })

  return (
    <main className="community-page directory-page">
      <button className="page-mobile-menu" type="button" onClick={scope.onMobileMenuToggle}>
        <span aria-hidden="true">☰</span>
        Community menu
      </button>
      <header className="directory-header">
        <p className="page-eyebrow">FIND YOUR PEOPLE</p>
        <h1>Discover servers</h1>
        <p>Browse public communities and join the conversations that matter to you.</p>
        <div className="directory-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.4 15.4 4.2 4.2" /></svg>
          <input
            value={scope.directorySearch}
            onChange={event => scope.setDirectorySearch(event.target.value)}
            placeholder="Search communities"
            aria-label="Search public servers"
          />
        </div>
      </header>
      {scope.directoryError && (
        <p className="chat-error" role="alert">
          {scope.directoryError}
          <button className="text-button" type="button" onClick={scope.onRetryDirectory}>Retry discovery</button>
        </p>
      )}
      {scope.directoryLoading ? (
        <div className="message-loading"><span className="loading-spinner" aria-hidden="true" />Loading public servers...</div>
      ) : scope.directoryError ? null : filteredServers.length === 0 ? (
        <div className="server-empty-state">
          <h2>{scope.directory.length ? 'No matching servers' : 'No public servers yet'}</h2>
          <p>{scope.directory.length ? 'Try a different search.' : 'Public communities will appear here when their owners enable discovery.'}</p>
        </div>
      ) : (
        <section className="directory-grid" aria-label="Public servers">
          {filteredServers.map(server => {
            const joined = scope.joinedServerIds.has(server.id)
            return (
              <article className="directory-card" key={server.id}>
                <div className="directory-card-top">
                  <span className="community-page-mark">{displayInitial(server.name)}</span>
                  <span className="community-member-count">{server.member_count} {server.member_count === 1 ? 'member' : 'members'}</span>
                </div>
                <p className="page-eyebrow">{server.category}</p>
                <h2>{server.name}</h2>
                <p className="directory-description">{server.description || 'A public Modular community.'}</p>
                <button
                  className={joined ? 'secondary-button' : 'primary-button'}
                  type="button"
                  disabled={scope.busy}
                  onClick={() => scope.onJoinServer(server)}
                >
                  {joined ? 'Open server' : scope.busy ? 'Joining...' : 'Join server'}
                </button>
              </article>
            )
          })}
        </section>
      )}
    </main>
  )
}
