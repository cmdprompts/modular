import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from './supabase'
import BugReportsCenter from './BugReportsCenter'
import {
  ServerDirectoryPage,
  ServerNavigation,
  ServerOverviewPage,
} from './ServerWorkspace'
import ServerInvitePage from './ServerInvitePage'
import { useServerWorkspace } from './ServerWorkspaceContext'
import './App.css'
import './ServerManagement.css'

const SettingsCenter = lazy(() => import('./SettingsCenter'))
const usernamePattern = /^[A-Za-z0-9_]{3,24}$/
const profileColumns = 'id, username, display_name, bio, avatar_path, created_at, last_seen_at'
const avatarBucket = 'modular-avatars'
const reactionEmojis = ['👍', '❤️', '😂', '🎉', '😮', '😢']
const settingsStorageKey = 'modular.settings.v1'
const defaultUiPreferences = {
  theme: 'dark',
  accentColor: '#746be8',
  density: 'comfortable',
  fontScale: 1,
  reducedMotion: false,
  highContrast: false,
  sendWithEnter: true,
  groupMessages: true,
  showTimestamps: true,
  showAvatars: true,
  timeFormat: 'system',
}

function readUiPreferences() {
  try {
    const saved = window.localStorage.getItem(settingsStorageKey)
    if (!saved) return defaultUiPreferences
    const parsed = JSON.parse(saved)
    const validFontScales = [0.9, 1, 1.1, 1.2]
    return {
      ...defaultUiPreferences,
      theme: ['dark', 'light', 'system'].includes(parsed.theme) ? parsed.theme : 'dark',
      accentColor: typeof parsed.accentColor === 'string'
        && /^#[\da-f]{6}$/i.test(parsed.accentColor)
        ? parsed.accentColor
        : defaultUiPreferences.accentColor,
      density: ['comfortable', 'compact'].includes(parsed.density) ? parsed.density : 'comfortable',
      fontScale: validFontScales.includes(Number(parsed.fontScale)) ? Number(parsed.fontScale) : 1,
      reducedMotion: typeof parsed.reducedMotion === 'boolean' ? parsed.reducedMotion : false,
      highContrast: typeof parsed.highContrast === 'boolean' ? parsed.highContrast : false,
      sendWithEnter: typeof parsed.sendWithEnter === 'boolean' ? parsed.sendWithEnter : true,
      groupMessages: typeof parsed.groupMessages === 'boolean' ? parsed.groupMessages : true,
      showTimestamps: typeof parsed.showTimestamps === 'boolean' ? parsed.showTimestamps : true,
      showAvatars: typeof parsed.showAvatars === 'boolean' ? parsed.showAvatars : true,
      timeFormat: ['system', '12h', '24h'].includes(parsed.timeFormat) ? parsed.timeFormat : 'system',
    }
  } catch (error) {
    console.warn('Unable to load saved Modular settings.', error)
    return defaultUiPreferences
  }
}

function formatMessageTime(message, timeFormat) {
  if (!message.createdAt || timeFormat === 'system') return message.time
  const date = new Date(message.createdAt)
  if (Number.isNaN(date.getTime())) return message.time
  return date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: timeFormat === '12h',
  })
}

function getErrorInfo(error) {
  if (!error || typeof error !== 'object') {
    return {
      message: error instanceof Error ? error.message : String(error),
      code: null,
      details: null,
      hint: null,
    }
  }

  let message = error.message
  if (typeof message !== 'string' || !message) {
    if (error instanceof Error) {
      message = error.name
    } else {
      try {
        message = JSON.stringify(error)
      } catch {
        message = 'Supabase returned an unreadable error object.'
      }
    }
  }

  const info = {
    message: message || 'An unexpected error occurred.',
    code: typeof error.code === 'string' ? error.code : null,
    details: typeof error.details === 'string' ? error.details : null,
    hint: typeof error.hint === 'string' ? error.hint : null,
  }
  if (error.cause && error.cause !== error) info.cause = getErrorInfo(error.cause)

  return info
}

function reportError(context, error) {
  const info = getErrorInfo(error)
  console.error(`[${context}]`, info)
  return info.message
}

function reportMessageActionError(context, error) {
  const message = reportError(context, error)
  const info = getErrorInfo(error)
  if (
    info.code === '42501'
    && info.message.toLowerCase().includes('permission denied for table messages')
  ) {
    return 'Message editing and deletion are not set up yet. Apply the 20261210000000_message_edit_delete.sql migration in Supabase, then try again.'
  }
  return message
}

function getAuthErrorMessage(error) {
  const info = getErrorInfo(error)
  const message = info.message.toLowerCase()

  if (info.code === 'invalid_credentials' || message.includes('invalid login credentials')) {
    return 'The email, username, or password is incorrect.'
  }
  if (message.includes('email not confirmed')) {
    return 'Confirm your email address before signing in.'
  }
  if (message.includes('unexpected end of json')) {
    return 'The sign-in service returned an incomplete response. Check your connection and try again. If this continues, verify that your Supabase Auth service is available.'
  }
  if (info.code === 'weak_password' || message.includes('password should be')) {
    return 'Choose a stronger password with at least 8 characters.'
  }
  if (info.code === 'user_already_exists' || message.includes('already registered')) {
    return 'An account already uses that email. Try logging in instead.'
  }

  return info.message
}

function getStorageErrorMessage(error) {
  const info = getErrorInfo(error)
  const message = info.message.toLowerCase()

  if (message.includes('bucket not found')) {
    return 'Profile-picture storage is not set up yet. Apply the Modular avatar storage migration in Supabase.'
  }
  if (
    info.code === '42501'
    || message.includes('row-level security')
    || message.includes('permission denied')
    || message.includes('not allowed')
  ) {
    return 'Supabase denied this profile-picture action. Check the Modular avatar Storage policies.'
  }

  return info.message
}

function withTimeout(promise, timeoutMessage, timeoutMs = 12000) {
  let timeoutId
  const timeout = new Promise((resolve, reject) => {
    timeoutId = window.setTimeout(
      () => reject(new Error(timeoutMessage)),
      timeoutMs
    )
  })

  return Promise.race([promise, timeout]).finally(() => {
    window.clearTimeout(timeoutId)
  })
}

async function requestWithTimeout(request, timeoutMessage, controllers) {
  const controller = new AbortController()
  controllers.push(controller)
  const timeoutId = window.setTimeout(() => controller.abort(), 12000)

  try {
    const { data, error } = await request(controller.signal)
    if (error) throw error
    return data
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(timeoutMessage, { cause: error })
    }
    throw error
  } finally {
    window.clearTimeout(timeoutId)
    const controllerIndex = controllers.indexOf(controller)
    if (controllerIndex >= 0) controllers.splice(controllerIndex, 1)
  }
}

function formatMessage(message, profileNames) {
  const storedName = typeof message.username === 'string' ? message.username.trim() : ''
  const userId = message.user_id || message.userId
  const profile = profileNames.get(userId)
  const username = profile?.username
    || (storedName && storedName.toLowerCase() !== 'guest' ? storedName : 'Unknown user')
  const name = profile?.display_name || username
  const createdAt = message.created_at || message.createdAt
  const parsedDate = new Date(createdAt)
  const time = Number.isFinite(parsedDate.getTime())
    ? parsedDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : 'Time unavailable'

  return {
    id: message.id,
    name,
    username,
    userId,
    createdAt,
    editedAt: message.edited_at || message.editedAt || null,
    time,
    text: message.content ?? message.text,
    avatarUrl: profile?.avatarUrl || '',
    isLocal: Boolean(message.isLocal),
  }
}

function groupMessageReactions(reactions, messageId, currentUserId) {
  const groups = new Map()
  for (const reaction of reactions) {
    if (reaction.message_id !== messageId) continue
    const group = groups.get(reaction.emoji) || {
      emoji: reaction.emoji,
      count: 0,
      reactedByMe: false,
    }
    group.count += 1
    group.reactedByMe ||= reaction.user_id === currentUserId
    groups.set(reaction.emoji, group)
  }
  return [...groups.values()]
}

function sameMessageReaction(first, second) {
  return first.message_id === second.message_id
    && first.user_id === second.user_id
    && first.emoji === second.emoji
}

function Avatar({ name, url, className = '' }) {
  const [failedUrl, setFailedUrl] = useState('')

  return (
    <span className={`avatar ${className}`}>
      {url && failedUrl !== url
        ? (
          <img
            src={url}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setFailedUrl(url)}
          />
        )
        : (name?.[0]?.toUpperCase() || '?')}
    </span>
  )
}

function isProfileOnline(profile, currentTime) {
  const lastSeen = Date.parse(profile?.last_seen_at || '')
  const age = currentTime - lastSeen
  return currentTime > 0 && Number.isFinite(lastSeen) && age >= 0 && age < 90000
}

function latestLastSeenAt(incomingProfile, existingProfile) {
  const incomingTime = Date.parse(incomingProfile?.last_seen_at || '')
  const existingTime = Date.parse(existingProfile?.last_seen_at || '')

  if (
    Number.isFinite(existingTime)
    && (!Number.isFinite(incomingTime) || existingTime > incomingTime)
  ) {
    return existingProfile.last_seen_at
  }

  return incomingProfile?.last_seen_at ?? existingProfile?.last_seen_at ?? null
}

function mergeMessages(current, incoming) {
  const messagesById = new Map(current.map(message => [message.id, message]))
  const localMessagesByContent = new Map()

  current.forEach(message => {
    if (!message.isLocal) return
    const key = JSON.stringify([message.userId, message.text])
    const localIds = localMessagesByContent.get(key) || []
    localIds.push(message.id)
    localMessagesByContent.set(key, localIds)
  })

  incoming.forEach(message => {
    if (!message.isLocal) {
      const key = JSON.stringify([message.userId, message.text])
      const matchingLocalId = localMessagesByContent.get(key)?.shift()
      if (matchingLocalId) messagesById.delete(matchingLocalId)
    }
    messagesById.set(message.id, message)
  })

  return [...messagesById.values()].sort(
    (first, second) => (Date.parse(first.createdAt) || 0) - (Date.parse(second.createdAt) || 0)
  )
}

function App() {
  const [messages, setMessages] = useState([])
  const [messageReactions, setMessageReactions] = useState([])
  const [reactionPickerMessageId, setReactionPickerMessageId] = useState(null)
  const [reactionFeatureStatus, setReactionFeatureStatus] = useState('idle')
  const [reactionFeatureError, setReactionFeatureError] = useState('')
  const [reactionBusy, setReactionBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [messageSearch, setMessageSearch] = useState('')
  const [editingMessageId, setEditingMessageId] = useState(null)
  const [editDraft, setEditDraft] = useState('')
  const [messageActionBusy, setMessageActionBusy] = useState(false)
  const [user, setUser] = useState(null)
  const [authInitialized, setAuthInitialized] = useState(false)
  const [profile, setProfile] = useState(null)
  const profileDirectoryRef = useRef(new Map())
  const [profilesById, setProfilesById] = useState({})
  const [profileStatus, setProfileStatus] = useState('idle')
  const [profileError, setProfileError] = useState('')
  const [profileAttempt, setProfileAttempt] = useState(0)
  const [profileEditorOpen, setProfileEditorOpen] = useState(false)
  const [settingsCenterOpen, setSettingsCenterOpen] = useState(false)
  const [bugReportsOpen, setBugReportsOpen] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [passwordNotice, setPasswordNotice] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [securityBusy, setSecurityBusy] = useState(false)
  const [securityNotice, setSecurityNotice] = useState('')
  const [securityError, setSecurityError] = useState('')
  const [uiPreferences, setUiPreferences] = useState(readUiPreferences)
  const uiPreferencesRef = useRef(uiPreferences)
  const [settingsPersistenceError, setSettingsPersistenceError] = useState('')
  const [systemTheme, setSystemTheme] = useState('dark')
  const [profileDraft, setProfileDraft] = useState({ displayName: '', bio: '' })
  const [avatarFile, setAvatarFile] = useState(null)
  const [avatarPreview, setAvatarPreview] = useState('')
  const [avatarRemovalRequested, setAvatarRemovalRequested] = useState(false)
  const [avatarUploading, setAvatarUploading] = useState(false)
  const avatarPreviewUrlRef = useRef('')
  const [profileBusy, setProfileBusy] = useState(false)
  const [selectedProfile, setSelectedProfile] = useState(null)
  const [profilePopupError, setProfilePopupError] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [authMode, setAuthMode] = useState('login')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authNotice, setAuthNotice] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [clearAnonymousSession, setClearAnonymousSession] = useState(false)
  const [presenceNow, setPresenceNow] = useState(0)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [activeScope, setActiveScope] = useState({
    page: 'chat',
    server: null,
    channel: null,
    serverId: null,
    channelId: null,
    memberIds: [],
    serverSchemaReady: null,
  })
  const activeScopeRef = useRef(activeScope)
  const messageIdsRef = useRef(new Set())
  const messagesContainerRef = useRef(null)
  const shouldFollowMessagesRef = useRef(true)

  const userId = user?.id
  const inviteMatch = window.location.pathname.match(/^\/invite\/([^/]+)\/?$/)
  const inviteToken = inviteMatch?.[1] || ''
  const channelName = activeScope.channel?.name || 'general'
  const canReadChat = activeScope.page === 'chat'
    && (!activeScope.serverId || Boolean(activeScope.channelId))
    && activeScope.serverSchemaReady !== null
  const canChat = canReadChat && !activeScope.channel?.is_archived
  const setScope = useCallback(nextScope => {
    setMessages([])
    setMessageSearch('')
    setMessageReactions([])
    messageIdsRef.current = new Set()
    setReactionPickerMessageId(null)
    setReactionFeatureStatus('idle')
    setReactionFeatureError('')
    setEditingMessageId(null)
    setEditDraft('')
    setError('')
    setLoading(true)
    setActiveScope(previous => ({
      ...nextScope,
      serverSchemaReady: previous.serverSchemaReady,
    }))
  }, [])

  function updateUiPreferences(changes) {
    const nextPreferences = { ...uiPreferencesRef.current, ...changes }
    uiPreferencesRef.current = nextPreferences
    setUiPreferences(nextPreferences)
    try {
      window.localStorage.setItem(settingsStorageKey, JSON.stringify(nextPreferences))
      setSettingsPersistenceError('')
    } catch (error) {
      console.warn('Unable to persist Modular settings.', error)
      setSettingsPersistenceError('Settings could not be saved in this browser.')
    }
  }
  const setServerSchemaReady = useCallback(serverSchemaReady => {
    setMessages([])
    setMessageSearch('')
    setMessageReactions([])
    messageIdsRef.current = new Set()
    setReactionPickerMessageId(null)
    setReactionFeatureStatus('idle')
    setReactionFeatureError('')
    setLoading(true)
    setActiveScope(previous => ({ ...previous, serverSchemaReady }))
  }, [])
  const profileHasUnsavedChanges = useCallback(() => Boolean(profile && (
    profileDraft.displayName !== (profile.display_name || profile.username)
    || profileDraft.bio !== (profile.bio || '')
    || avatarFile
    || avatarRemovalRequested
  )), [profile, profileDraft, avatarFile, avatarRemovalRequested])
  const closeProfileEditor = useCallback(() => {
    if (profileBusy) return
    if (profileHasUnsavedChanges() && !window.confirm('Discard your unsaved profile changes?')) return
    setProfileEditorOpen(false)
    if (avatarPreviewUrlRef.current) {
      URL.revokeObjectURL(avatarPreviewUrlRef.current)
      avatarPreviewUrlRef.current = ''
    }
    setAvatarFile(null)
    setAvatarPreview(profile?.avatarUrl || '')
    setAvatarRemovalRequested(false)
  }, [profile, profileBusy, profileHasUnsavedChanges])

  useEffect(() => {
    const colorScheme = window.matchMedia('(prefers-color-scheme: light)')
    const updateSystemTheme = event => setSystemTheme(event.matches ? 'light' : 'dark')
    updateSystemTheme(colorScheme)
    colorScheme.addEventListener('change', updateSystemTheme)
    return () => colorScheme.removeEventListener('change', updateSystemTheme)
  }, [])

  useEffect(() => {
    activeScopeRef.current = activeScope
  }, [activeScope])

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setAuthInitialized(true)

      if (event === 'PASSWORD_RECOVERY') {
        setAuthMode('reset-password')
      }

      if (session?.user.is_anonymous) {
        setUser(null)
        setProfile(null)
        profileDirectoryRef.current.clear()
        setProfilesById({})
        setProfileStatus('idle')
        setMessages([])
        setMessageReactions([])
        messageIdsRef.current = new Set()
        setReactionPickerMessageId(null)
        setReactionFeatureStatus('idle')
        setReactionFeatureError('')
        setAuthNotice('Anonymous sessions are no longer supported. Please sign in or create an account.')
        setAuthBusy(true)
        setClearAnonymousSession(true)
        return
      }

      setUser(session?.user || null)

      if (session && (event === 'INITIAL_SESSION' || event === 'SIGNED_IN')) {
        if (event === 'SIGNED_IN') {
          setAuthMode('login')
          setAuthNotice('')
        }
        setLoading(true)
        setProfileStatus('loading')
        setProfileError('')
      } else if (!session) {
        setAuthMode('login')
        setActiveScope({
          page: 'chat',
          server: null,
          channel: null,
          serverId: null,
          channelId: null,
          memberIds: [],
          serverSchemaReady: null,
        })
        setProfile(null)
        profileDirectoryRef.current.clear()
        setProfilesById({})
        setProfileStatus('idle')
        setProfileError('')
        setMessages([])
        setMessageReactions([])
        messageIdsRef.current = new Set()
        setReactionPickerMessageId(null)
        setReactionFeatureStatus('idle')
        setReactionFeatureError('')
        setLoading(false)
        setError('')
      }
    })

    return () => subscription.unsubscribe()
  }, [])

  useEffect(() => () => {
    if (avatarPreviewUrlRef.current) {
      URL.revokeObjectURL(avatarPreviewUrlRef.current)
    }
  }, [])

  useEffect(() => {
    if (!clearAnonymousSession) return undefined

    let active = true

    async function signOutAnonymousSession() {
      try {
        const { error: signOutError } = await supabase.auth.signOut()
        if (signOutError) throw signOutError
        setSettingsCenterOpen(false)
        setNewPassword('')
        setConfirmPassword('')
      } catch (err) {
        if (active) {
          setError(reportError('Clearing anonymous session', err))
          setAuthNotice('Could not clear the old anonymous session. Please try signing out again.')
        }
      } finally {
        if (active) {
          setClearAnonymousSession(false)
          setAuthBusy(false)
        }
      }
    }

    signOutAnonymousSession()

    return () => {
      active = false
    }
  }, [clearAnonymousSession])

  useEffect(() => {
    if (!userId) return

    let active = true
    let channel
    let reactionChannel
    const profileDirectory = profileDirectoryRef.current
    const requestControllers = []
    const reactionEvents = []
    let profileLoaded = false
    let reactionSubscriptionFailure = ''

    function applyProfileRows(rows) {
      const normalizedRows = rows.map(row => {
        const existingProfile = profileDirectory.get(row.id)
        return {
          ...row,
          last_seen_at: latestLastSeenAt(row, existingProfile),
          avatarUrl: row.avatarUrl || '',
        }
      })

      normalizedRows.forEach(row => profileDirectory.set(row.id, row))
      setProfilesById(previous => {
        const updatedProfiles = { ...previous }
        normalizedRows.forEach(row => {
          updatedProfiles[row.id] = {
            ...row,
            last_seen_at: latestLastSeenAt(row, previous[row.id]),
          }
        })
        return updatedProfiles
      })
      setMessages(previous =>
        previous.map(message => formatMessage(message, profileDirectory))
      )
    }

    async function hydrateProfileAvatars(rows) {
      const hydratedProfiles = await Promise.all(rows.map(async row => {
        if (!row.avatar_path) return { ...row, avatarUrl: '' }

        try {
          const result = await withTimeout(
            supabase.storage
              .from(avatarBucket)
              .createSignedUrl(row.avatar_path, 3600),
            'Loading a profile picture timed out.'
          )
          if (result.error) throw result.error
          return { ...row, avatarUrl: result.data.signedUrl }
        } catch (err) {
          if (active) setError(reportError('Loading profile picture', err))
          return { ...row, avatarUrl: '' }
        }
      }))

      if (active) {
        applyProfileRows(hydratedProfiles)
        const ownProfile = profileDirectory.get(userId)
        if (ownProfile) setProfile(ownProfile)
      }
    }

    async function loadProfileRows(ids) {
      const uniqueIds = [...new Set(ids.filter(Boolean))]
      if (!uniqueIds.length) return []

      const rows = await requestWithTimeout(
        signal => supabase
          .from('profiles')
          .select(profileColumns)
          .in('id', uniqueIds)
          .abortSignal(signal),
        'Loading profile details timed out. Check your connection and try again.',
        requestControllers
      )
      if (!active) return []
      applyProfileRows(rows)
      void hydrateProfileAvatars(rows)
      return rows
    }

    async function loadMessageReactions(messageIds) {
      const selectedColumns = 'message_id, user_id, emoji'
      const ids = [...messageIds]
      if (!ids.length) {
        return requestWithTimeout(
          signal => supabase
            .from('message_reactions')
            .select(selectedColumns)
            .limit(0)
            .abortSignal(signal),
          'Checking message reactions timed out.',
          requestControllers
        )
      }

      const rows = []
      for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100)
        const batchRows = await requestWithTimeout(
          signal => supabase
            .from('message_reactions')
            .select(selectedColumns)
            .in('message_id', batch)
            .abortSignal(signal),
          'Loading message reactions timed out.',
          requestControllers
        )
        rows.push(...batchRows)
      }
      return rows
    }

    function subscribeToMessageReactions() {
      reactionChannel = supabase
        .channel(`message-reactions-${crypto.randomUUID()}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'message_reactions',
          },
          payload => {
            if (!active || !messageIdsRef.current.has(payload.new.message_id)) return
            reactionEvents.push({ type: 'INSERT', reaction: payload.new })
            setMessageReactions(previous => (
              previous.some(reaction => sameMessageReaction(reaction, payload.new))
                ? previous
                : [...previous, payload.new]
            ))
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'DELETE',
            schema: 'public',
            table: 'message_reactions',
          },
          payload => {
            if (!active || !messageIdsRef.current.has(payload.old?.message_id)) return
            reactionEvents.push({ type: 'DELETE', reaction: payload.old })
            setMessageReactions(previous =>
              previous.filter(reaction => !sameMessageReaction(reaction, payload.old))
            )
          }
        )
        .subscribe((status, subscribeError) => {
          if (!active) return
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            reactionSubscriptionFailure = subscribeError
              ? reportError('Message reaction subscription', subscribeError)
              : `Message reaction subscription failed (${status}).`
            setReactionFeatureStatus('unavailable')
            setReactionFeatureError(reactionSubscriptionFailure)
          }
        })
    }

    async function initializeMessageReactions() {
      try {
        subscribeToMessageReactions()
        const rows = await loadMessageReactions(messageIdsRef.current)
        if (!active) return
        const reconciledRows = reactionEvents.reduce((currentRows, event) => {
          if (event.type === 'INSERT') {
            return currentRows.some(reaction => sameMessageReaction(reaction, event.reaction))
              ? currentRows
              : [...currentRows, event.reaction]
          }
          return currentRows.filter(reaction => !sameMessageReaction(reaction, event.reaction))
        }, rows)
        setMessageReactions(reconciledRows)
        setReactionFeatureStatus(reactionSubscriptionFailure ? 'unavailable' : 'ready')
        setReactionFeatureError(reactionSubscriptionFailure)
      } catch (reactionError) {
        if (!active) return
        if (reactionChannel) {
          supabase.removeChannel(reactionChannel)
          reactionChannel = null
        }
        const info = getErrorInfo(reactionError)
        const missingTable = info.code === '42P01'
          || info.code === 'PGRST205'
          || info.message.toLowerCase().includes('message_reactions')
        setReactionFeatureStatus('unavailable')
        setReactionFeatureError(
          missingTable
            ? 'Emoji reactions need the 20261211000000_message_reactions.sql migration. Apply it after the message edit/delete migration.'
            : reportError('Loading message reactions', reactionError)
        )
      }
    }

    async function startChat() {
      if (canReadChat) {
        setMessageReactions([])
        messageIdsRef.current = new Set()
        setReactionPickerMessageId(null)
        setReactionFeatureStatus('checking')
        setReactionFeatureError('')
      }

      try {
        channel = supabase
          .channel(`messages-live-${crypto.randomUUID()}`)
          .on(
            'postgres_changes',
            {
              event: 'INSERT',
              schema: 'public',
              table: 'messages',
            },
            async payload => {
              if (!active || !canReadChat) return
              if (
                (payload.new.server_id || null) !== (activeScope.serverId || null)
                || (payload.new.channel_id || null) !== (activeScope.channelId || null)
              ) return
              const authorId = payload.new.user_id
              messageIdsRef.current.add(payload.new.id)
              if (authorId && !profileDirectory.has(authorId)) {
                try {
                  await loadProfileRows([authorId])
                } catch (err) {
                  if (active) setError(reportError('Loading message profile', err))
                }
              }
              if (!active) return
              setMessages(previous =>
                mergeMessages(previous, [formatMessage(payload.new, profileDirectory)])
              )
            }
          )
          .on(
            'postgres_changes',
            {
              event: 'UPDATE',
              schema: 'public',
              table: 'messages',
            },
            payload => {
              if (!active || !canReadChat) return
              if (
                (payload.new.server_id || null) !== (activeScope.serverId || null)
                || (payload.new.channel_id || null) !== (activeScope.channelId || null)
              ) return
              messageIdsRef.current.add(payload.new.id)
              setMessages(previous =>
                mergeMessages(previous, [formatMessage(payload.new, profileDirectory)])
              )
            }
          )
          .on(
            'postgres_changes',
            {
              event: 'DELETE',
              schema: 'public',
              table: 'messages',
            },
            payload => {
              const deletedId = payload.old?.id
              if (!active || !canReadChat || deletedId == null) return
              messageIdsRef.current.delete(deletedId)
              setMessageReactions(previous =>
                previous.filter(reaction => reaction.message_id !== deletedId)
              )
              setMessages(previous => previous.filter(message => message.id !== deletedId))
              setEditingMessageId(current => current === deletedId ? null : current)
            }
          )
          .on(
            'postgres_changes',
            {
              event: 'INSERT',
              schema: 'public',
              table: 'profiles',
            },
            payload => {
              if (!active) return
              const newProfile = { ...payload.new, avatarUrl: '' }
              applyProfileRows([newProfile])
              if (newProfile.avatar_path) void hydrateProfileAvatars([newProfile])
            }
          )
          .on(
            'postgres_changes',
            {
              event: 'UPDATE',
              schema: 'public',
              table: 'profiles',
            },
            payload => {
              if (!active) return
              const previous = profileDirectory.get(payload.new.id)
              const avatarUnchanged = previous?.avatar_path === payload.new.avatar_path
              const updatedProfile = {
                ...payload.new,
                avatarUrl: avatarUnchanged ? previous.avatarUrl : '',
              }
              applyProfileRows([updatedProfile])
              if (updatedProfile.id === userId) setProfile(updatedProfile)
              if (updatedProfile.avatar_path && !avatarUnchanged) {
                void hydrateProfileAvatars([updatedProfile])
              }
            }
          )
          .subscribe((status, subscribeError) => {
            if (!active) return
            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
              const message = subscribeError
                ? reportError('Realtime subscription', subscribeError)
                : `Realtime subscription failed (${status}).`
              setError(message)
            }
          })

        const currentProfile = await requestWithTimeout(
          signal => supabase
            .from('profiles')
            .select(profileColumns)
            .eq('id', userId)
            .maybeSingle()
            .abortSignal(signal),
          'Loading your profile timed out. Check your connection and try again.',
          requestControllers
        )
        if (!active) return
        if (!currentProfile) {
          throw new Error('Your profile was not found. Apply the profile SQL migration, then retry.')
        }

        applyProfileRows([currentProfile])
        setProfile(currentProfile)
        setProfileStatus('ready')
        profileLoaded = true
        void hydrateProfileAvatars([currentProfile])
        void requestWithTimeout(
          signal => supabase
            .from('profiles')
            .select(profileColumns)
            .order('created_at', { ascending: false })
            .limit(100)
            .abortSignal(signal),
          'Loading the member list timed out.',
          requestControllers
        ).then(rows => {
          if (!active) return
          applyProfileRows(rows)
          void hydrateProfileAvatars(rows)
        }).catch(err => {
          if (active) setError(reportError('Loading member list', err))
        })

        if (!canReadChat) return

        let data
        try {
          data = await requestWithTimeout(
            signal => {
              let query = supabase.from('messages').select('*')
              if (activeScope.serverId) {
                query = query
                  .eq('server_id', activeScope.serverId)
                  .eq('channel_id', activeScope.channelId)
              } else if (activeScope.serverSchemaReady !== false) {
                query = query.is('server_id', null).is('channel_id', null)
              }
              return query
                .order('created_at', { ascending: true })
                .abortSignal(signal)
            },
            'Loading messages timed out. Check your connection and try again.',
            requestControllers
          )
        } catch (messageError) {
          const errorInfo = getErrorInfo(messageError)
          if (
            activeScope.serverId
            || errorInfo.code !== '42703'
            || !errorInfo.message.toLowerCase().includes('server_id')
          ) throw messageError

          data = await requestWithTimeout(
            signal => supabase
              .from('messages')
              .select('*')
              .order('created_at', { ascending: true })
              .abortSignal(signal),
            'Loading messages timed out. Check your connection and try again.',
            requestControllers
          )
        }
        if (!active) return

        const messageUserIds = [...new Set(
          data.map(message => message.user_id).filter(Boolean)
        )]
        data.forEach(message => messageIdsRef.current.add(message.id))
        await loadProfileRows(messageUserIds)
        if (!active) return

        setMessages(previous =>
          mergeMessages(previous, data.map(message => formatMessage(message, profileDirectory)))
        )
        void initializeMessageReactions()
      } catch (err) {
        if (active) {
          const message = reportError(profileLoaded ? 'Loading chat data' : 'Loading profile', err)
          if (!profileLoaded) {
            setProfile(null)
            setProfileStatus('error')
            setProfileError(message)
          } else {
            setError(message)
          }
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    startChat()

    return () => {
      active = false
      requestControllers.forEach(controller => controller.abort())
      if (channel) supabase.removeChannel(channel)
      if (reactionChannel) supabase.removeChannel(reactionChannel)
    }
  }, [
    userId,
    profileAttempt,
    activeScope.page,
    activeScope.serverId,
    activeScope.channelId,
    activeScope.serverSchemaReady,
    canReadChat,
  ])

  useEffect(() => {
    const initialTimerId = window.setTimeout(() => setPresenceNow(Date.now()), 0)
    const timerId = window.setInterval(() => setPresenceNow(Date.now()), 15000)
    return () => {
      window.clearTimeout(initialTimerId)
      window.clearInterval(timerId)
    }
  }, [])

  useEffect(() => {
    const container = messagesContainerRef.current
    if (!container || !shouldFollowMessagesRef.current) return
    container.scrollTop = container.scrollHeight
  }, [messages])

  useEffect(() => {
    if (!profileEditorOpen && !settingsCenterOpen && !bugReportsOpen && !selectedProfile && !profilePopupError) {
      return undefined
    }

    function handleEscape(event) {
      if (event.key !== 'Escape') return
      if (profileEditorOpen) {
        closeProfileEditor()
      } else if (settingsCenterOpen) {
        if (passwordBusy || securityBusy) return
        if ((newPassword || confirmPassword) && !window.confirm('Discard the unsaved password change?')) return
        setSettingsCenterOpen(false)
        setNewPassword('')
        setConfirmPassword('')
        setPasswordError('')
        setPasswordNotice('')
        setSecurityError('')
        setSecurityNotice('')
      } else if (bugReportsOpen) {
        setBugReportsOpen(false)
      } else {
        setSelectedProfile(null)
        setProfilePopupError('')
      }
    }

    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [
    profileEditorOpen,
    settingsCenterOpen,
    newPassword,
    confirmPassword,
    passwordBusy,
    securityBusy,
    bugReportsOpen,
    selectedProfile,
    profilePopupError,
    closeProfileEditor,
  ])

  useEffect(() => {
    if (!userId || profileStatus !== 'ready') return undefined

    let active = true
    async function updateLastSeen() {
      const lastSeenAt = new Date().toISOString()
      const { error: updateError } = await supabase
        .from('profiles')
        .update({ last_seen_at: lastSeenAt })
        .eq('id', userId)

      if (updateError) {
        if (active) setError(reportError('Updating online status', updateError))
        return
      }

      if (active) {
        const cachedProfile = profileDirectoryRef.current.get(userId)
        if (!cachedProfile) {
          setError('Your profile could not be refreshed for online status.')
          return
        }

        setPresenceNow(Date.now())
        const updatedProfile = { ...cachedProfile, last_seen_at: lastSeenAt }
        profileDirectoryRef.current.set(userId, updatedProfile)
        setProfile(previous => (
          previous?.id === userId
            ? { ...previous, last_seen_at: lastSeenAt }
            : previous
        ))
        setProfilesById(previous => ({
          ...previous,
          [userId]: {
            ...(previous[userId] || updatedProfile),
            last_seen_at: lastSeenAt,
          },
        }))
      }
    }

    void updateLastSeen()
    const intervalId = window.setInterval(() => {
      void updateLastSeen()
    }, 30000)

    return () => {
      active = false
      window.clearInterval(intervalId)
    }
  }, [userId, profileStatus])

  useEffect(() => {
    if (!activeScope.serverId || !activeScope.memberIds.length) return undefined
    let active = true

    async function loadServerMemberProfiles() {
      try {
        const memberProfiles = []
        for (let index = 0; index < activeScope.memberIds.length; index += 100) {
          const ids = activeScope.memberIds.slice(index, index + 100)
          const { data, error: profilesError } = await supabase
            .from('profiles')
            .select(profileColumns)
            .in('id', ids)
          if (profilesError) throw profilesError
          memberProfiles.push(...(data || []))
        }

        if (!active) return
        const normalizedProfiles = memberProfiles.map(row => {
          const existing = profileDirectoryRef.current.get(row.id)
          return {
            ...row,
            avatarUrl: existing?.avatar_path === row.avatar_path
              ? existing.avatarUrl || ''
              : '',
          }
        })
        normalizedProfiles.forEach(row => profileDirectoryRef.current.set(row.id, row))
        setProfilesById(previous => ({
          ...previous,
          ...Object.fromEntries(normalizedProfiles.map(row => [row.id, row])),
        }))

        await Promise.all(normalizedProfiles.map(async row => {
          if (!row.avatar_path || row.avatarUrl) return
          try {
            const result = await withTimeout(
              supabase.storage
                .from(avatarBucket)
                .createSignedUrl(row.avatar_path, 3600),
              'Loading a member profile picture timed out.'
            )
            if (result.error) throw result.error
            if (!active) return
            const updated = { ...row, avatarUrl: result.data.signedUrl }
            profileDirectoryRef.current.set(row.id, updated)
            setProfilesById(previous => ({ ...previous, [row.id]: updated }))
          } catch (avatarError) {
            if (active) reportError('Loading server member picture', avatarError)
          }
        }))
      } catch (profilesError) {
        if (active) setError(reportError('Loading server member profiles', profilesError))
      }
    }

    void loadServerMemberProfiles()
    return () => {
      active = false
    }
  }, [activeScope.serverId, activeScope.memberIds])

  async function handleAuthSubmit(event) {
    event.preventDefault()
    setError('')
    setAuthNotice('')

    const normalizedEmail = email.trim()
    const normalizedUsername = username.trim()

    if (authMode === 'signup' && !usernamePattern.test(normalizedUsername)) {
      setError('Use 3–24 letters, numbers, or underscores for your username.')
      return
    }

    setAuthBusy(true)

    try {
      if (authMode === 'reset-request') {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(
          normalizedEmail,
          { redirectTo: window.location.origin }
        )
        if (resetError) throw resetError
        setAuthNotice('If an account exists for that email, a password reset link is on its way.')
        return
      }

      if (authMode === 'reset-password') {
        const { error: updateError } = await supabase.auth.updateUser({ password })
        if (updateError) throw updateError
        setPassword('')
        setAuthNotice('Your password has been updated. Continue to Modular when you are ready.')
        return
      }

      if (authMode === 'signup') {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            data: { username: normalizedUsername },
            emailRedirectTo: inviteToken ? window.location.href : window.location.origin,
          },
        })

        if (signUpError) {
          if (signUpError.code === '23505') {
            throw new Error(
              'That username is already taken. Please choose another.',
              { cause: signUpError }
            )
          }
          throw signUpError
        }

        setPassword('')
        setAuthNotice(
          data.session
            ? 'Your account is ready.'
            : 'Check your email to confirm your account, then sign in.'
        )
      } else {
        if (normalizedEmail.includes('@')) {
          const { error: signInError } = await supabase.auth.signInWithPassword({
            email: normalizedEmail,
            password,
          })
          if (signInError) throw signInError
        } else {
          if (!usernamePattern.test(normalizedEmail)) {
            throw new Error('Enter a valid email address or username.')
          }

          const { data, error: usernameLoginError } = await supabase.functions.invoke(
            'username-login',
            { body: { username: normalizedEmail, password } }
          )
          if (usernameLoginError) {
            const status = usernameLoginError.context instanceof Response
              ? usernameLoginError.context.status
              : null
            if (status === 401) {
              throw new Error('The email, username, or password is incorrect.')
            }
            if (status === 403) {
              throw new Error('Confirm your email address before signing in.')
            }
            if (status === 404) {
              throw new Error(
                'Username sign-in is not set up yet. Deploy the username-login Supabase function.'
              )
            }
            if (status === 503) {
              throw new Error(
                'Username sign-in setup is incomplete. Apply the 20261212000000_username_login_lookup.sql migration.'
              )
            }
            if (status === 429) {
              throw new Error('Too many sign-in attempts. Try again later.')
            }
            throw new Error('Username sign-in is temporarily unavailable.', {
              cause: usernameLoginError,
            })
          }

          const session = data?.session
          if (
            typeof session?.access_token !== 'string'
            || typeof session?.refresh_token !== 'string'
          ) {
            throw new Error('Username sign-in returned an invalid session.')
          }
          const { error: sessionError } = await supabase.auth.setSession({
            access_token: session.access_token,
            refresh_token: session.refresh_token,
          })
          if (sessionError) throw sessionError
        }
        setPassword('')
      }
    } catch (err) {
      reportError('Authentication', err)
      setError(getAuthErrorMessage(err))
    } finally {
      setAuthBusy(false)
    }
  }

  function openProfileEditor() {
    if (!profile) return
    if (avatarPreviewUrlRef.current) {
      URL.revokeObjectURL(avatarPreviewUrlRef.current)
      avatarPreviewUrlRef.current = ''
    }
    setProfileDraft({
      displayName: profile.display_name || profile.username,
      bio: profile.bio || '',
    })
    setAvatarFile(null)
    setAvatarPreview(profile.avatarUrl || '')
    setAvatarRemovalRequested(false)
    setProfileEditorOpen(true)
    setError('')
  }

  function selectAvatar(event) {
    const file = event.target.files?.[0]
    if (!file) return

    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
      setError('Choose a JPG, PNG, WebP, or GIF image.')
      event.target.value = ''
      return
    }

    if (file.size > 5 * 1024 * 1024) {
      setError('Profile pictures must be 5 MB or smaller.')
      event.target.value = ''
      return
    }

    setError('')
    if (avatarPreviewUrlRef.current) {
      URL.revokeObjectURL(avatarPreviewUrlRef.current)
    }
    const previewUrl = URL.createObjectURL(file)
    avatarPreviewUrlRef.current = previewUrl
    setAvatarFile(file)
    setAvatarPreview(previewUrl)
    setAvatarRemovalRequested(false)
    event.target.value = ''
  }

  function removeAvatarSelection() {
    if (avatarPreviewUrlRef.current) {
      URL.revokeObjectURL(avatarPreviewUrlRef.current)
      avatarPreviewUrlRef.current = ''
    }
    setAvatarFile(null)
    setAvatarPreview('')
    setAvatarRemovalRequested(true)
  }

  async function saveProfile(event) {
    event.preventDefault()
    if (!profile || !userId) return

    const displayName = profileDraft.displayName.trim()
    const bio = profileDraft.bio.trim()
    if (!displayName || displayName.length > 32) {
      setError('Display names must be between 1 and 32 characters.')
      return
    }
    if (bio.length > 300) {
      setError('Biographies must be 300 characters or fewer.')
      return
    }

    setProfileBusy(true)
    setError('')
    let uploadedPath = ''
    const previousAvatarPath = profile.avatar_path

    try {
      const updates = { display_name: displayName, bio }
      if (avatarRemovalRequested) updates.avatar_path = null

      if (avatarFile) {
        const extensionByType = {
          'image/jpeg': 'jpg',
          'image/png': 'png',
          'image/webp': 'webp',
          'image/gif': 'gif',
        }
        uploadedPath = `${userId}/${crypto.randomUUID()}.${extensionByType[avatarFile.type]}`
        setAvatarUploading(true)
        try {
          const { error: uploadError } = await supabase.storage
            .from(avatarBucket)
            .upload(uploadedPath, avatarFile, {
              contentType: avatarFile.type,
              upsert: false,
            })
          if (uploadError) throw uploadError
        } finally {
          setAvatarUploading(false)
        }
        updates.avatar_path = uploadedPath
      }

      const { data, error: updateError } = await supabase
        .from('profiles')
        .update(updates)
        .eq('id', userId)
        .select(profileColumns)
        .single()
      if (updateError) throw updateError

      if (previousAvatarPath && previousAvatarPath !== data.avatar_path) {
        const { error: removeError } = await supabase.storage
          .from(avatarBucket)
          .remove([previousAvatarPath])
        if (removeError) {
          setError(
            `Profile saved, but the previous picture could not be removed: ${getStorageErrorMessage(removeError)}`
          )
        }
      }

      let avatarUrl = ''
      if (data.avatar_path) {
        try {
          const result = await withTimeout(
            supabase.storage
              .from(avatarBucket)
              .createSignedUrl(data.avatar_path, 3600),
            'The profile was saved, but loading its picture timed out.'
          )
          if (result.error) throw result.error
          avatarUrl = result.data.signedUrl
        } catch (avatarError) {
          reportError('Loading saved profile picture', avatarError)
          setError(getStorageErrorMessage(avatarError))
        }
      }

      const updatedProfile = { ...data, avatarUrl }
      profileDirectoryRef.current.set(userId, updatedProfile)
      setProfile(updatedProfile)
      setProfilesById(previous => ({ ...previous, [userId]: updatedProfile }))
      setMessages(previous => previous.map(message => (
        message.userId === userId
          ? formatMessage({ ...message, username: data.username }, new Map([[userId, updatedProfile]]))
          : message
      )))
      if (avatarPreviewUrlRef.current) {
        URL.revokeObjectURL(avatarPreviewUrlRef.current)
        avatarPreviewUrlRef.current = ''
      }
      setAvatarFile(null)
      setAvatarPreview(avatarUrl)
      setAvatarRemovalRequested(false)
      setProfileEditorOpen(false)
    } catch (err) {
      if (uploadedPath) {
        const { error: cleanupError } = await supabase.storage
          .from(avatarBucket)
          .remove([uploadedPath])
        if (cleanupError) {
          console.error('[Removing incomplete profile picture upload]', getErrorInfo(cleanupError))
        }
      }
      reportError('Saving profile', err)
      setError(getStorageErrorMessage(err))
    } finally {
      setAvatarUploading(false)
      setProfileBusy(false)
    }
  }

  async function openUserProfile(targetId) {
    setProfilePopupError('')
    setSelectedProfile({ id: targetId, loading: true })

    try {
      let targetProfile = profilesById[targetId]
      if (!targetProfile) {
        const { data, error: profileFetchError } = await supabase
          .from('profiles')
          .select(profileColumns)
          .eq('id', targetId)
          .maybeSingle()
        if (profileFetchError) throw profileFetchError
        if (!data) throw new Error('This user profile is unavailable.')
        targetProfile = data
      }

      let avatarUrl = targetProfile.avatarUrl || ''
      if (targetProfile.avatar_path && !avatarUrl) {
        const result = await withTimeout(
          supabase.storage
            .from(avatarBucket)
            .createSignedUrl(targetProfile.avatar_path, 3600),
          'Loading this profile picture timed out.'
        )
        if (result.error) throw result.error
        avatarUrl = result.data.signedUrl
      }

      setSelectedProfile({ ...targetProfile, avatarUrl })
    } catch (err) {
      setSelectedProfile(null)
      setProfilePopupError(reportError('Opening user profile', err))
    }
  }

  async function logOut() {
    setError('')
    setLoggingOut(true)

    try {
      const { error: signOutError } = await supabase.auth.signOut()
      if (signOutError) throw signOutError
    } catch (err) {
      setError(reportError('Signing out', err))
    } finally {
      setLoggingOut(false)
    }
  }

  async function changePassword(event) {
    event.preventDefault()
    setPasswordError('')
    setPasswordNotice('')

    if (newPassword.length < 8) {
      setPasswordError('Choose a password with at least 8 characters.')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('The passwords do not match.')
      return
    }

    setPasswordBusy(true)
    try {
      const { error: updateError } = await supabase.auth.updateUser({
        password: newPassword,
      })
      if (updateError) throw updateError

      setNewPassword('')
      setConfirmPassword('')
      setPasswordNotice('Your password has been updated.')
    } catch (err) {
      reportError('Changing password', err)
      setPasswordError(getAuthErrorMessage(err))
    } finally {
      setPasswordBusy(false)
    }
  }

  async function sendPasswordReset() {
    setSecurityBusy(true)
    setSecurityError('')
    setSecurityNotice('')
    try {
      if (!user?.email) throw new Error('Your account email is unavailable.')
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(user.email, {
        redirectTo: window.location.origin,
      })
      if (resetError) throw resetError
      setSecurityNotice('If this email has an account, a password reset link is on its way.')
    } catch (resetError) {
      setSecurityError(getAuthErrorMessage(resetError))
    } finally {
      setSecurityBusy(false)
    }
  }

  async function signOutOtherSessions() {
    setSecurityBusy(true)
    setSecurityError('')
    setSecurityNotice('')
    try {
      const { error: signOutError } = await supabase.auth.signOut({ scope: 'others' })
      if (signOutError) throw signOutError
      setSecurityNotice('Other active sessions have been signed out.')
    } catch (signOutError) {
      setSecurityError(getAuthErrorMessage(signOutError))
    } finally {
      setSecurityBusy(false)
    }
  }

  function retryProfileLoad() {
    setProfile(null)
    setProfileStatus('loading')
    setProfileError('')
    setError('')
    setLoading(true)
    setProfileAttempt(attempt => attempt + 1)
  }

  async function sendMessage(event) {
    event.preventDefault()

    const text = draft.trim()
    if (!text || !user || !profile || !canChat) return
    const messageScope = {
      serverId: activeScope.serverId,
      channelId: activeScope.channelId,
    }

    setDraft('')
    setError('')

    const localId = `local-${crypto.randomUUID()}`
    const localMessage = {
      ...formatMessage({
        id: localId,
        username: profile.username,
        user_id: user.id,
        created_at: new Date().toISOString(),
        content: text,
      }, new Map([[user.id, profile]])),
      isLocal: true,
    }

    setMessages(previous => mergeMessages(previous, [localMessage]))

    try {
      const newMessage = {
        username: profile.username,
        content: text,
        user_id: user.id,
      }
      if (messageScope.serverId) {
        newMessage.server_id = messageScope.serverId
        newMessage.channel_id = messageScope.channelId
      }

      const { data, error: insertError } = await supabase
        .from('messages')
        .insert(newMessage)
        .select()
        .single()

      if (insertError) throw insertError
      if (
        activeScopeRef.current.serverId === messageScope.serverId
        && activeScopeRef.current.channelId === messageScope.channelId
      ) {
        messageIdsRef.current.add(data.id)
        setMessages(previous =>
          mergeMessages(
            previous.filter(message => message.id !== localId),
            [formatMessage(data, new Map([[user.id, profile]]))]
          )
        )
      }
    } catch (err) {
      setMessages(previous => previous.filter(message => message.id !== localId))
      setError(reportError('Sending message', err))
      if (
        activeScopeRef.current.serverId === messageScope.serverId
        && activeScopeRef.current.channelId === messageScope.channelId
      ) {
        setDraft(text)
      }
    }
  }

  function startEditingMessage(message) {
    if (!canChat || message.isLocal || message.userId !== userId) return
    setError('')
    setEditingMessageId(message.id)
    setEditDraft(message.text)
  }

  function cancelMessageEdit() {
    if (messageActionBusy) return
    setEditingMessageId(null)
    setEditDraft('')
  }

  async function saveMessageEdit(event, message) {
    event.preventDefault()
    const content = editDraft.trim()
    if (!content) {
      setError('A message cannot be empty.')
      return
    }
    if (!user || !canChat || message.userId !== user.id) return

    const targetScope = activeScopeRef.current
    setMessageActionBusy(true)
    setError('')
    try {
      const { data, error: updateError } = await supabase
        .from('messages')
        .update({ content })
        .eq('id', message.id)
        .eq('user_id', user.id)
        .select('*')
        .single()

      if (updateError) throw updateError
      if (
        activeScopeRef.current.page === targetScope.page
        && activeScopeRef.current.serverId === targetScope.serverId
        && activeScopeRef.current.channelId === targetScope.channelId
      ) {
        setMessages(previous =>
          mergeMessages(previous, [formatMessage(data, profileDirectoryRef.current)])
        )
        setEditingMessageId(null)
        setEditDraft('')
      }
    } catch (editError) {
      if (
        activeScopeRef.current.page === targetScope.page
        && activeScopeRef.current.serverId === targetScope.serverId
        && activeScopeRef.current.channelId === targetScope.channelId
      ) {
        setError(reportMessageActionError('Editing message', editError))
      }
    } finally {
      setMessageActionBusy(false)
    }
  }

  async function deleteMessage(message) {
    if (!user || !canChat || message.userId !== user.id || messageActionBusy) return
    if (!window.confirm('Delete this message? This action cannot be undone.')) return

    const targetScope = activeScopeRef.current
    setMessageActionBusy(true)
    setError('')
    try {
      const { data, error: deleteError } = await supabase
        .from('messages')
        .delete()
        .eq('id', message.id)
        .eq('user_id', user.id)
        .select('id')
        .maybeSingle()

      if (deleteError) throw deleteError
      if (!data) throw new Error('This message could not be found or is no longer available.')
      if (
        activeScopeRef.current.page === targetScope.page
        && activeScopeRef.current.serverId === targetScope.serverId
        && activeScopeRef.current.channelId === targetScope.channelId
      ) {
        messageIdsRef.current.delete(message.id)
        setMessageReactions(previous =>
          previous.filter(reaction => reaction.message_id !== message.id)
        )
        setReactionPickerMessageId(current => current === message.id ? null : current)
        setMessages(previous => previous.filter(item => item.id !== message.id))
        setEditingMessageId(current => current === message.id ? null : current)
        setEditDraft('')
      }
    } catch (deleteError) {
      if (
        activeScopeRef.current.page === targetScope.page
        && activeScopeRef.current.serverId === targetScope.serverId
        && activeScopeRef.current.channelId === targetScope.channelId
      ) {
        setError(reportMessageActionError('Deleting message', deleteError))
      }
    } finally {
      setMessageActionBusy(false)
    }
  }

  async function toggleMessageReaction(message, emoji) {
    if (
      !user
      || !canChat
      || reactionFeatureStatus !== 'ready'
      || reactionBusy
      || !messageIdsRef.current.has(message.id)
    ) return

    const existing = messageReactions.find(reaction => (
      reaction.message_id === message.id
      && reaction.user_id === user.id
      && reaction.emoji === emoji
    ))
    setReactionBusy(true)
    setReactionFeatureError('')
    try {
      if (existing) {
        const { data, error: deleteError } = await supabase
          .from('message_reactions')
          .delete()
          .eq('message_id', message.id)
          .eq('user_id', user.id)
          .eq('emoji', emoji)
          .select('message_id, user_id, emoji')
          .maybeSingle()

        if (deleteError) throw deleteError
        if (messageIdsRef.current.has(message.id)) {
          setMessageReactions(previous =>
            previous.filter(reaction => !sameMessageReaction(
              reaction,
              data || { message_id: message.id, user_id: user.id, emoji }
            ))
          )
        }
      } else {
        const { data, error: insertError } = await supabase
          .from('message_reactions')
          .insert({ message_id: message.id, user_id: user.id, emoji })
          .select('message_id, user_id, emoji')
          .single()

        if (insertError) throw insertError
        if (
          messageIdsRef.current.has(message.id)
          && !messageReactions.some(reaction => sameMessageReaction(reaction, data))
        ) {
          setMessageReactions(previous => (
            previous.some(reaction => sameMessageReaction(reaction, data))
              ? previous
              : [...previous, data]
          ))
        }
      }
      setReactionPickerMessageId(null)
    } catch (reactionError) {
      if (messageIdsRef.current.has(message.id)) {
        setReactionFeatureError(reportError('Updating message reaction', reactionError))
      }
    } finally {
      setReactionBusy(false)
    }
  }

  const onlineMembers = Object.values(profilesById)
    .filter(member => (
      isProfileOnline(member, presenceNow)
      && (!activeScope.serverId || activeScope.memberIds?.includes(member.id))
    ))
    .sort((first, second) => (
      (first.display_name || first.username).localeCompare(
        second.display_name || second.username
      )
    ))

  if (!authInitialized) {
    return (
      <main className="auth-screen app-initializing" aria-busy="true">
        <section className="auth-card loading-card">
          <div className="welcome-logo auth-logo">M</div>
          <p>Restoring your Modular session...</p>
          <span className="loading-spinner" aria-label="Loading" />
        </section>
      </main>
    )
  }

  if (!user || authMode === 'reset-password') {
    const signingUp = authMode === 'signup'
    const requestingReset = authMode === 'reset-request'
    const resettingPassword = authMode === 'reset-password'

    return (
      <main className="auth-screen">
        <section className="auth-card">
          <div className="welcome-logo auth-logo">M</div>
          <h1>
            {signingUp
              ? 'Create your account'
              : requestingReset
                ? 'Reset your password'
                : resettingPassword
                  ? 'Choose a new password'
                  : 'Welcome back'}
          </h1>
          <p className="auth-description">
            {signingUp
              ? 'Join your Modular community.'
              : requestingReset
                ? 'We will email you a secure password reset link.'
                : resettingPassword
                  ? 'Choose a new password for your account.'
                  : 'Sign in with your email or username.'}
          </p>

          {inviteToken && <ServerInvitePage token={inviteToken} user={null} />}

          <form className="auth-form" onSubmit={handleAuthSubmit}>
            {signingUp && (
              <label>
                Username
                <input
                  type="text"
                  value={username}
                  onChange={event => setUsername(event.target.value)}
                  autoComplete="username"
                  minLength={3}
                  maxLength={24}
                  pattern="[A-Za-z0-9_]{3,24}"
                  required
                />
              </label>
            )}

            {!resettingPassword && (
              <label>
                {authMode === 'login' ? 'Email or username' : 'Email'}
                <input
                  type={authMode === 'login' ? 'text' : 'email'}
                  value={email}
                  onChange={event => setEmail(event.target.value)}
                  autoComplete={authMode === 'login' ? 'username' : 'email'}
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
              </label>
            )}

            {!requestingReset && (
              <label>
                {resettingPassword ? 'New password' : 'Password'}
                <input
                  type="password"
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                  autoComplete={signingUp || resettingPassword ? 'new-password' : 'current-password'}
                  minLength={8}
                  required
                />
              </label>
            )}

            <button type="submit" disabled={authBusy}>
              {authBusy
                ? 'Please wait...'
                : signingUp
                  ? 'Create account'
                  : requestingReset
                    ? 'Send reset link'
                    : resettingPassword
                      ? 'Update password'
                      : 'Log in'}
            </button>
          </form>

          <p className="auth-switch">
            {resettingPassword
              ? 'Finished resetting?'
              : requestingReset
                ? 'Remember your password?'
                : signingUp
                  ? 'Already have an account?'
                  : 'New to Modular?'}
            <button
              type="button"
              onClick={() => {
                if (resettingPassword && user) {
                  setAuthMode('login')
                } else {
                  setAuthMode(requestingReset || signingUp ? 'login' : 'signup')
                }
                setError('')
                setAuthNotice('')
              }}
            >
              {resettingPassword
                ? 'Continue to chat'
                : requestingReset || signingUp
                  ? 'Log in'
                  : 'Sign up'}
            </button>
          </p>

          {authMode === 'login' && (
            <button
              className="text-button forgot-password"
              type="button"
              onClick={() => {
                setAuthMode('reset-request')
                setEmail('')
                setError('')
                setAuthNotice('')
              }}
            >
              Forgot password?
            </button>
          )}
          {error && <p className="auth-error" role="alert">{error}</p>}
          {authNotice && <p className="auth-notice" role="status">{authNotice}</p>}
        </section>
      </main>
    )
  }

  if (inviteToken) {
    return <ServerInvitePage token={inviteToken} user={user} />
  }

  const resolvedTheme = uiPreferences.theme === 'system' ? systemTheme : uiPreferences.theme

  return (
    <div
      className={`app${mobileMenuOpen ? ' mobile-menu-open' : ''}`}
      data-resolved-theme={resolvedTheme}
      data-density={uiPreferences.density}
      data-high-contrast={String(uiPreferences.highContrast)}
      data-reduced-motion={String(uiPreferences.reducedMotion)}
      style={{
        '--settings-accent': uiPreferences.accentColor,
        '--settings-font-scale': uiPreferences.fontScale,
      }}
    >
      <ServerNavigation
        userId={userId}
        onOpenBugReports={() => setBugReportsOpen(true)}
        mobileMenuOpen={mobileMenuOpen}
        onMobileMenuClose={() => setMobileMenuOpen(false)}
        onMobileMenuToggle={() => setMobileMenuOpen(open => !open)}
        onScopeChange={setScope}
        onSchemaReady={setServerSchemaReady}
        footer={(
          <div className="profile">
            <button
              className="avatar-button"
              type="button"
              aria-label="View your profile"
              onClick={() => openUserProfile(userId)}
            >
              <Avatar
                name={profile?.display_name || profile?.username || 'User'}
                url={profile?.avatarUrl}
                className="me"
              />
            </button>
            <div className="profile-info">
              <strong>
                {profile?.display_name || profile?.username || (profileStatus === 'loading' ? 'Loading profile...' : 'Profile unavailable')}
              </strong>
              <small>@{profile?.username || user.email}</small>
            </div>
            <button
              className="profile-edit-button"
              type="button"
              onClick={openProfileEditor}
              disabled={!profile}
            >
              Edit
            </button>
            <button
              className="profile-edit-button profile-settings-button"
              type="button"
              onClick={() => {
                setPasswordError('')
                setPasswordNotice('')
                setSecurityError('')
                setSecurityNotice('')
                setSettingsCenterOpen(true)
              }}
            >
              Settings
            </button>
            <button
              className="logout-button"
              type="button"
              onClick={logOut}
              disabled={loggingOut}
            >
              {loggingOut ? '...' : 'Log out'}
            </button>
          </div>
        )}
      >
        <WorkspaceContent
          mobileMenuOpen={mobileMenuOpen}
          setMobileMenuOpen={setMobileMenuOpen}
          activeScope={activeScope}
          channelName={channelName}
          messagesContainerRef={messagesContainerRef}
          shouldFollowMessagesRef={shouldFollowMessagesRef}
          loading={loading}
          messages={messages}
          messageSearch={messageSearch}
          setMessageSearch={setMessageSearch}
          messageReactions={messageReactions}
          reactionPickerMessageId={reactionPickerMessageId}
          setReactionPickerMessageId={setReactionPickerMessageId}
          reactionFeatureStatus={reactionFeatureStatus}
          reactionFeatureError={reactionFeatureError}
          reactionBusy={reactionBusy}
          onToggleMessageReaction={toggleMessageReaction}
          error={error}
          profileStatus={profileStatus}
          profileError={profileError}
          retryProfileLoad={retryProfileLoad}
          draft={draft}
          setDraft={setDraft}
          profile={profile}
          currentUserId={userId}
          canChat={canChat}
          sendMessage={sendMessage}
          editingMessageId={editingMessageId}
          editDraft={editDraft}
          setEditDraft={setEditDraft}
          messageActionBusy={messageActionBusy}
          onStartMessageEdit={startEditingMessage}
          onCancelMessageEdit={cancelMessageEdit}
          onSaveMessageEdit={saveMessageEdit}
          onDeleteMessage={deleteMessage}
          onlineMembers={onlineMembers}
          openUserProfile={openUserProfile}
          onOpenBugReports={() => setBugReportsOpen(true)}
          preferences={uiPreferences}
        />
        {settingsCenterOpen && (
          <Suspense fallback={<div className="settings-center-loading" role="status">Loading settings...</div>}>
            <SettingsCenter
              user={user}
              profile={profile}
              preferences={uiPreferences}
              onUpdatePreference={updateUiPreferences}
              persistenceError={settingsPersistenceError}
              onClose={() => {
                setSettingsCenterOpen(false)
                setNewPassword('')
                setConfirmPassword('')
                setPasswordError('')
                setPasswordNotice('')
                setSecurityError('')
                setSecurityNotice('')
              }}
              onEditProfile={openProfileEditor}
              onLogout={logOut}
              loggingOut={loggingOut}
              newPassword={newPassword}
              setNewPassword={setNewPassword}
              confirmPassword={confirmPassword}
              setConfirmPassword={setConfirmPassword}
              passwordBusy={passwordBusy}
              passwordNotice={passwordNotice}
              passwordError={passwordError}
              onChangePassword={changePassword}
              securityBusy={securityBusy}
              securityNotice={securityNotice}
              securityError={securityError}
              onResetPassword={sendPasswordReset}
              onSignOutOthers={signOutOtherSessions}
              onOpenBugReports={() => {
                setSettingsCenterOpen(false)
                setBugReportsOpen(true)
              }}
            />
          </Suspense>
        )}
      </ServerNavigation>

      {profileEditorOpen && (
        <div className="modal-backdrop">
          <section className="profile-dialog" role="dialog" aria-modal="true" aria-labelledby="profile-edit-title">
            <div className="dialog-heading">
              <div>
                <h2 id="profile-edit-title">Edit profile</h2>
                <p>Update how you appear to your community.</p>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="Close profile editor"
                onClick={closeProfileEditor}
              >
                ×
              </button>
            </div>

            <form className="profile-form" onSubmit={saveProfile}>
              <div className="avatar-controls">
                <label className="avatar-upload">
                  <Avatar
                    name={profileDraft.displayName || profile?.username}
                    url={avatarPreview}
                  />
                  <span>{avatarPreview ? 'Change picture' : 'Add a picture'}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    onChange={selectAvatar}
                    disabled={profileBusy}
                  />
                </label>
                {avatarPreview && (
                  <button
                    className="text-button avatar-remove-button"
                    type="button"
                    onClick={removeAvatarSelection}
                    disabled={profileBusy}
                  >
                    Remove picture
                  </button>
                )}
              </div>
              {avatarUploading && (
                <div className="avatar-upload-progress" role="status" aria-live="polite">
                  <span>Uploading profile picture...</span>
                  <progress aria-label="Uploading profile picture" />
                </div>
              )}

              <label>
                Display name
                <input
                  value={profileDraft.displayName}
                  onChange={event => setProfileDraft(previous => ({
                    ...previous,
                    displayName: event.target.value,
                  }))}
                  maxLength={32}
                  required
                  disabled={profileBusy}
                />
              </label>

              <label>
                Username
                <input value={`@${profile?.username || ''}`} disabled />
              </label>

              <label>
                Biography
                <textarea
                  value={profileDraft.bio}
                  onChange={event => setProfileDraft(previous => ({
                    ...previous,
                    bio: event.target.value,
                  }))}
                  maxLength={300}
                  rows={4}
                  disabled={profileBusy}
                />
                <small>{profileDraft.bio.length}/300</small>
              </label>

              {profileHasUnsavedChanges() && (
                <p className="dialog-notice" role="status">You have unsaved profile changes.</p>
              )}
              {error && <p className="dialog-error" role="alert">{error}</p>}
              <div className="dialog-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={closeProfileEditor}
                  disabled={profileBusy}
                >
                  Cancel
                </button>
                <button className="primary-button" type="submit" disabled={profileBusy}>
                  {profileBusy ? 'Saving...' : 'Save changes'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {(selectedProfile || profilePopupError) && (
        <div className="modal-backdrop">
          <section className="user-profile-dialog" role="dialog" aria-modal="true" aria-labelledby="user-profile-title">
            <button
              className="icon-button dialog-close"
              type="button"
              aria-label="Close user profile"
              onClick={() => {
                setSelectedProfile(null)
                setProfilePopupError('')
              }}
            >
              ×
            </button>
            {selectedProfile?.loading
              ? <p className="dialog-loading">Loading profile...</p>
              : selectedProfile
                ? (
                  <>
                    <Avatar
                      name={selectedProfile.display_name || selectedProfile.username}
                      url={selectedProfile.avatarUrl}
                      className="profile-dialog-avatar"
                    />
                    <h2 id="user-profile-title">
                      {selectedProfile.display_name || selectedProfile.username}
                    </h2>
                    <p className="profile-handle">@{selectedProfile.username}</p>
                    <p className="profile-bio">{selectedProfile.bio || 'No biography yet.'}</p>
                    <p className="profile-status">
                      <span className={isProfileOnline(selectedProfile, presenceNow) ? 'online-dot' : 'offline-dot'} />
                      {isProfileOnline(selectedProfile, presenceNow) ? 'Online' : 'Offline'}
                    </p>
                    <p className="profile-created">
                      Joined {selectedProfile.created_at
                        ? new Date(selectedProfile.created_at).toLocaleDateString()
                        : 'date unavailable'}
                    </p>
                  </>
                )
                : <p className="dialog-error" role="alert">{profilePopupError}</p>}
          </section>
        </div>
      )}

      {bugReportsOpen && (
        <BugReportsCenter userId={userId} onClose={() => setBugReportsOpen(false)} />
      )}
    </div>
  )
}

function WorkspaceContent({
  mobileMenuOpen,
  setMobileMenuOpen,
  activeScope,
  channelName,
  messagesContainerRef,
  shouldFollowMessagesRef,
  loading,
  messages,
  messageSearch,
  setMessageSearch,
  messageReactions,
  reactionPickerMessageId,
  setReactionPickerMessageId,
  reactionFeatureStatus,
  reactionFeatureError,
  reactionBusy,
  onToggleMessageReaction,
  error,
  profileStatus,
  profileError,
  retryProfileLoad,
  draft,
  setDraft,
  profile,
  currentUserId,
  canChat,
  sendMessage,
  editingMessageId,
  editDraft,
  setEditDraft,
  messageActionBusy,
  onStartMessageEdit,
  onCancelMessageEdit,
  onSaveMessageEdit,
  onDeleteMessage,
  onlineMembers,
  openUserProfile,
  onOpenBugReports,
  preferences,
}) {
  const scope = useServerWorkspace()
  const searchTerm = messageSearch.trim().toLocaleLowerCase()
  const visibleMessages = searchTerm
    ? messages.filter(message => (
      `${message.text}\n${message.name}`.toLocaleLowerCase().includes(searchTerm)
    ))
    : messages

  if (scope.page === 'overview') return <ServerOverviewPage scope={scope} />
  if (scope.page === 'directory') return <ServerDirectoryPage scope={scope} />

  return (
    <>
      <main className="chat">
        <header className="chat-header">
          <button
            className="mobile-menu-toggle"
            type="button"
            aria-label={mobileMenuOpen ? 'Close community menu' : 'Open community menu'}
            aria-expanded={mobileMenuOpen}
            aria-controls="community-menu"
            onClick={() => setMobileMenuOpen(open => !open)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <span aria-hidden="true">{activeScope.channel?.is_private ? '⌑' : '#'}</span>
          <strong>{channelName}</strong>
          <div className="message-search">
            <input
              type="search"
              aria-label="Search current channel messages"
              placeholder="Search messages"
              value={messageSearch}
              onChange={event => setMessageSearch(event.target.value)}
            />
          </div>
          <div className="header-right">
            {activeScope.channel?.topic || activeScope.server?.name || 'A place for your community'}
          </div>
          <button
            className="header-help-button"
            type="button"
            onClick={onOpenBugReports}
          >
            Report a bug
          </button>
        </header>

        <section
          className="messages"
          ref={messagesContainerRef}
          onScroll={event => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
            shouldFollowMessagesRef.current = scrollHeight - scrollTop - clientHeight < 120
          }}
          aria-label={`Messages in ${channelName}`}
          aria-busy={loading}
        >
          {!loading && messages.length === 0 && !searchTerm && (
            <div className="empty-chat">
              <div className="empty-chat-mark" aria-hidden="true">#</div>
              <h1>This is the beginning of #{channelName}</h1>
              <p>Start the conversation with your community.</p>
            </div>
          )}
          {!loading && searchTerm && visibleMessages.length === 0 && (
            <div className="empty-chat">
              <div className="empty-chat-mark" aria-hidden="true">⌕</div>
              <h1>No matching messages</h1>
              <p>Try another phrase or clear your search.</p>
              <button type="button" onClick={() => setMessageSearch('')}>Clear search</button>
            </div>
          )}

          {loading && (
            <div className="message-loading" role="status" aria-live="polite">
              <span className="loading-spinner" aria-hidden="true" />
              Loading messages...
            </div>
          )}
          {error && <p className="chat-error" role="alert">{error}</p>}
          {reactionFeatureError && (
            <p className="chat-error chat-feature-notice" role="alert">{reactionFeatureError}</p>
          )}
          {profileStatus === 'error' && (
            <div className="profile-load-error" role="alert">
              <p>{profileError}</p>
              <button type="button" onClick={retryProfileLoad}>Retry profile loading</button>
            </div>
          )}

          {visibleMessages.map((message, index) => {
            const previousMessage = searchTerm ? null : visibleMessages[index - 1]
            const messageDate = Date.parse(message.createdAt)
            const previousDate = Date.parse(previousMessage?.createdAt)
            const grouped = preferences.groupMessages
              && previousMessage?.userId === message.userId
              && Number.isFinite(messageDate)
              && Number.isFinite(previousDate)
              && messageDate - previousDate >= 0
              && messageDate - previousDate < 5 * 60 * 1000
            const reactionGroups = groupMessageReactions(
              messageReactions,
              message.id,
              currentUserId
            )

            return (
              <article
                className={`message${grouped ? ' message-grouped' : ''}${message.isLocal ? ' message-pending' : ''}${preferences.showAvatars ? '' : ' message-no-avatar'}`}
                key={message.id}
                aria-label={`${message.name}, ${message.time}${message.editedAt ? ', edited' : ''}: ${message.text}`}
              >
                {preferences.showAvatars && (grouped
                  ? <span className="message-avatar-spacer" aria-hidden="true" />
                  : (
                    <button
                      className="avatar-button"
                      type="button"
                      aria-label={`View ${message.name}'s profile`}
                      onClick={() => openUserProfile(message.userId)}
                    >
                      <Avatar name={message.name} url={message.avatarUrl} />
                    </button>
                  ))}

                <div className="message-content">
                  <div className="message-meta">
                    {!grouped && (
                      <button
                        className="message-author"
                        type="button"
                        onClick={() => openUserProfile(message.userId)}
                      >
                        {message.name}
                      </button>
                    )}
                    {preferences.showTimestamps && (
                      <time
                        dateTime={message.createdAt || undefined}
                        title={message.createdAt ? new Date(message.createdAt).toLocaleString() : ''}
                      >
                        {formatMessageTime(message, preferences.timeFormat)}
                      </time>
                    )}
                    {message.editedAt && <span className="message-edited">edited</span>}
                    {canChat && !message.isLocal && message.userId === currentUserId && (
                      <div className="message-actions" role="group" aria-label="Message actions">
                        <button
                          className="message-action-button"
                          type="button"
                          aria-label="Edit message"
                          title="Edit message"
                          disabled={messageActionBusy}
                          onClick={() => onStartMessageEdit(message)}
                        >
                          Edit
                        </button>
                        <button
                          className="message-action-button message-delete-button"
                          type="button"
                          aria-label="Delete message"
                          title="Delete message"
                          disabled={messageActionBusy}
                          onClick={() => onDeleteMessage(message)}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                  {editingMessageId === message.id ? (
                    <form
                      className="message-edit-form"
                      onSubmit={event => onSaveMessageEdit(event, message)}
                    >
                      <textarea
                        autoFocus
                        aria-label="Edit message"
                        value={editDraft}
                        maxLength={2000}
                        disabled={messageActionBusy}
                        onChange={event => setEditDraft(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            onCancelMessageEdit()
                          }
                        }}
                      />
                      <div className="message-edit-actions">
                        <span>Esc to cancel</span>
                        <button
                          className="message-action-button"
                          type="button"
                          disabled={messageActionBusy}
                          onClick={onCancelMessageEdit}
                        >
                          Cancel
                        </button>
                        <button
                          className="message-save-button"
                          type="submit"
                          disabled={messageActionBusy || !editDraft.trim()}
                        >
                          {messageActionBusy ? 'Saving...' : 'Save'}
                        </button>
                      </div>
                    </form>
                  ) : <p>{message.text}</p>}
                  {!message.isLocal && (reactionGroups.length > 0 || (
                    canChat && reactionFeatureStatus === 'ready'
                  )) && (
                    <div className="message-reactions">
                      {reactionGroups.map(reaction => (
                        <button
                          className={`message-reaction${reaction.reactedByMe ? ' is-selected' : ''}`}
                          key={reaction.emoji}
                          type="button"
                          aria-label={`${reaction.emoji}, ${reaction.count} reactions`}
                          aria-pressed={reaction.reactedByMe}
                          disabled={!canChat || reactionBusy}
                          onClick={() => onToggleMessageReaction(message, reaction.emoji)}
                        >
                          <span aria-hidden="true">{reaction.emoji}</span>
                          <span>{reaction.count}</span>
                        </button>
                      ))}
                      {canChat && reactionFeatureStatus === 'ready' && (
                        <div className="message-reaction-control">
                          <button
                            className="message-reaction-add"
                            type="button"
                            aria-label="Add a reaction"
                            aria-expanded={reactionPickerMessageId === message.id}
                            disabled={reactionBusy}
                            onClick={() => setReactionPickerMessageId(current => (
                              current === message.id ? null : message.id
                            ))}
                          >
                            +
                          </button>
                          {reactionPickerMessageId === message.id && (
                            <div className="message-reaction-picker" role="group" aria-label="Choose a reaction">
                              {reactionEmojis.map(emoji => (
                                <button
                                  key={emoji}
                                  type="button"
                                  aria-label={`React with ${emoji}`}
                                  disabled={reactionBusy}
                                  onClick={() => onToggleMessageReaction(message, emoji)}
                                >
                                  {emoji}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </article>
            )
          })}
        </section>

        <form className="message-input" onSubmit={sendMessage}>
          <input
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder={activeScope.channel?.is_archived
              ? `Archived #${channelName} (read-only)`
              : `Message #${channelName}`}
            aria-label={`Message #${channelName}`}
            maxLength={2000}
            disabled={!profile || loading || !canChat}
            onKeyDown={event => {
              if (event.key === 'Enter' && !preferences.sendWithEnter) event.preventDefault()
            }}
          />
          <button type="submit" disabled={!profile || loading || !canChat}>Send</button>
        </form>
      </main>

      <aside className="members" aria-label="Community members">
        <h3>ONLINE <span>{onlineMembers.length}</span></h3>
        {onlineMembers.map(member => (
          <button
            className="member"
            key={member.id}
            type="button"
            onClick={() => openUserProfile(member.id)}
          >
            <Avatar
              name={member.display_name || member.username}
              url={member.avatarUrl}
            />
            <span>{member.display_name || member.username}</span>
            <span className="online-dot" aria-label="Online" />
          </button>
        ))}
        {onlineMembers.length === 0 && (
          <p className="members-empty">No one else is online right now.</p>
        )}
      </aside>
    </>
  )
}

export default App
