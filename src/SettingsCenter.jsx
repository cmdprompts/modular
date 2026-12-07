import { useMemo, useState } from 'react'
import packageInfo from '../package.json'
import { useServerWorkspace } from './ServerWorkspaceContext'
import './SettingsCenter.css'

const settingsSections = [
  {
    id: 'account',
    label: 'Account',
    description: 'Email, username, account status, sign out',
    keywords: 'email username created joined status delete logout',
    icon: 'account',
  },
  {
    id: 'profile',
    label: 'Profile',
    description: 'Display name, biography, profile picture',
    keywords: 'avatar photo picture bio display name',
    icon: 'profile',
  },
  {
    id: 'appearance',
    label: 'Appearance',
    description: 'Theme, accent colour, density, motion',
    keywords: 'dark light system colour color font size scale',
    icon: 'appearance',
  },
  {
    id: 'notifications',
    label: 'Notifications',
    description: 'Notification delivery and quiet hours',
    keywords: 'browser sound direct messages mentions friends server events',
    icon: 'notifications',
  },
  {
    id: 'privacy',
    label: 'Privacy & safety',
    description: 'Profile visibility, messages, blocks, read receipts',
    keywords: 'privacy friends direct messages online status activity blocked users',
    icon: 'privacy',
  },
  {
    id: 'security',
    label: 'Security',
    description: 'Password, email verification, active sessions',
    keywords: 'password reset sessions sign out two factor authentication',
    icon: 'security',
  },
  {
    id: 'accessibility',
    label: 'Accessibility',
    description: 'Text scale, contrast, reduced motion',
    keywords: 'font size readability keyboard screen reader density animations',
    icon: 'accessibility',
  },
  {
    id: 'chat',
    label: 'Chat',
    description: 'Enter-to-send, timestamps, avatars, grouping',
    keywords: 'messages layout emoji links media typing',
    icon: 'chat',
  },
  {
    id: 'language',
    label: 'Language & region',
    description: 'Supported language and time display',
    keywords: 'locale timezone date format 12 24 hour',
    icon: 'language',
  },
  {
    id: 'support',
    label: 'Support & about',
    description: 'Bug reports, help, version, legal information',
    keywords: 'help centre report problem terms privacy guidelines credits',
    icon: 'support',
  },
]

const accentPresets = [
  { label: 'Violet', value: '#746be8' },
  { label: 'Blue', value: '#397ee8' },
  { label: 'Teal', value: '#168f86' },
  { label: 'Rose', value: '#c4507b' },
]

function Icon({ name }) {
  const paths = {
    account: <><circle cx="12" cy="8" r="3.3" /><path d="M5.5 20v-1.6a6.5 6.5 0 0 1 13 0V20z" /></>,
    profile: <><circle cx="12" cy="8" r="3" /><path d="M5.5 20a6.5 6.5 0 0 1 13 0M18 5v4M16 7h4" /></>,
    appearance: <><path d="M12 3v18a9 9 0 1 0 0-18Z" /><path d="M12 3a9 9 0 0 0 0 18" /></>,
    notifications: <><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4" /></>,
    privacy: <><path d="M12 3 19 6v5c0 5-3 8-7 10-4-2-7-5-7-10V6z" /><path d="m9 12 2 2 4-4" /></>,
    security: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3" /></>,
    accessibility: <><circle cx="12" cy="4.5" r="1.5" /><path d="M5 8h14M12 8v12m0-7-4 5m4-5 4 5" /></>,
    chat: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-5 4v-4.5a2.5 2.5 0 0 1-1-2z" /><path d="M8 9h8M8 12h5" /></>,
    language: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18m0-18a14 14 0 0 0 0 18" /></>,
    support: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.6 2.6 0 1 1 4.6 1.7c-1.1 1.2-2.1 1.4-2.1 3M12 17.5v.1" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.4 15.4 4.2 4.2" /></>,
  }

  return (
    <svg className="settings-icon" viewBox="0 0 24 24" aria-hidden="true">
      {paths[name]}
    </svg>
  )
}

function ToggleSetting({ label, description, checked, onChange }) {
  return (
    <label className="settings-toggle">
      <span className="settings-toggle-copy">
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={event => onChange(event.target.checked)}
      />
      <span className="settings-toggle-track" aria-hidden="true" />
    </label>
  )
}

function SelectSetting({ label, description, value, options, onChange }) {
  return (
    <label className="settings-field">
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <select value={value} onChange={event => onChange(event.target.value)}>
        {options.map(option => (
          <option value={option.value} key={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  )
}

function InfoCard({ title, children, tone = 'default' }) {
  return (
    <div className={`settings-info-card settings-info-card-${tone}`}>
      <strong>{title}</strong>
      <div>{children}</div>
    </div>
  )
}

function dateLabel(value) {
  if (!value) return 'Unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Unavailable'
    : date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
}

export default function SettingsCenter({
  user,
  profile,
  preferences,
  onUpdatePreference,
  persistenceError,
  onClose,
  onEditProfile,
  onLogout,
  loggingOut,
  newPassword,
  setNewPassword,
  confirmPassword,
  setConfirmPassword,
  passwordBusy,
  passwordNotice,
  passwordError,
  onChangePassword,
  securityBusy,
  securityNotice,
  securityError,
  onResetPassword,
  onSignOutOthers,
  onOpenBugReports,
}) {
  const workspace = useServerWorkspace()
  const canManageServer = ['owner', 'admin'].includes(workspace.selectedServer?.role)
  const sections = useMemo(
    () => canManageServer
      ? [
          ...settingsSections.slice(0, 8),
          {
            id: 'server',
            label: 'Server management',
            description: 'Current server settings and member tools',
            keywords: 'server name discovery roles members channels categories moderation',
            icon: 'support',
          },
          ...settingsSections.slice(8),
        ]
      : settingsSections,
    [canManageServer]
  )
  const [activeSection, setActiveSection] = useState('account')
  const [search, setSearch] = useState('')
  const [confirmOtherSessions, setConfirmOtherSessions] = useState(false)

  const matches = sections.filter(section => (
    `${section.label} ${section.description} ${section.keywords}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase())
  ))
  const visibleSection = sections.some(section => section.id === activeSection)
    ? activeSection
    : 'account'
  const active = sections.find(section => section.id === visibleSection) || sections[0]
  const emailVerified = Boolean(user?.email_confirmed_at || user?.confirmed_at)
  const hasPasswordDraft = Boolean(newPassword || confirmPassword)

  function closeSettings() {
    if (passwordBusy || securityBusy) return
    if (hasPasswordDraft && !window.confirm('Discard the unsaved password change?')) return
    onClose()
  }

  function changeSearch(value) {
    setSearch(value)
    if (!value.trim()) return
    const matchedSections = sections.filter(section => (
      `${section.label} ${section.description} ${section.keywords}`
        .toLocaleLowerCase()
        .includes(value.trim().toLocaleLowerCase())
    ))
    if (matchedSections.length && !matchedSections.some(section => section.id === activeSection)) {
      setActiveSection(matchedSections[0].id)
    }
  }

  function update(key, value) {
    onUpdatePreference({ [key]: value })
  }

  function openServerSettings() {
    if (passwordBusy || securityBusy) return
    if (hasPasswordDraft && !window.confirm('Discard the unsaved password change?')) return
    onClose()
    workspace.onOpenSettings()
  }

  function openBugReports() {
    if (passwordBusy || securityBusy) return
    if (hasPasswordDraft && !window.confirm('Discard the unsaved password change?')) return
    onClose()
    onOpenBugReports()
  }

  function renderSection() {
    if (visibleSection === 'account') {
      return (
        <>
          <div className="settings-card settings-account-card">
            <div className="settings-card-heading">
              <span className="settings-avatar">
                {(profile?.display_name || profile?.username || user?.email || 'M').slice(0, 1).toUpperCase()}
              </span>
              <div>
                <h3>{profile?.display_name || profile?.username || 'Your account'}</h3>
                <p>Signed in to Modular</p>
              </div>
              <span className={`settings-status-pill${emailVerified ? ' is-good' : ''}`}>
                {emailVerified ? 'Verified' : 'Email unverified'}
              </span>
            </div>
            <div className="settings-details-grid">
              <div><span>Email address</span><strong>{user?.email || 'Unavailable'}</strong></div>
              <div><span>Username</span><strong>{profile?.username ? `@${profile.username}` : 'Unavailable'}</strong></div>
              <div><span>Account created</span><strong>{dateLabel(user?.created_at || profile?.created_at)}</strong></div>
              <div><span>Account status</span><strong>{user ? 'Signed in' : 'Unavailable'}</strong></div>
            </div>
          </div>
          <div className="settings-actions-card">
            <div>
              <h3>Sign out</h3>
              <p>End this Modular session on this device.</p>
            </div>
            <button type="button" className="settings-danger-button" onClick={onLogout} disabled={loggingOut || securityBusy}>
              {loggingOut ? 'Signing out...' : 'Log out'}
            </button>
          </div>
          <InfoCard title="Account deletion is not available in the app" tone="notice">
            <p>
              Deleting an account requires a protected server-side process. Modular does not expose a
              client-side deletion action or service-role credentials.
            </p>
          </InfoCard>
        </>
      )
    }

    if (visibleSection === 'profile') {
      return (
        <div className="settings-card settings-profile-card">
          <div className="settings-card-heading">
            {profile?.avatarUrl
              ? <img className="settings-avatar-image" src={profile.avatarUrl} alt="" />
              : (
                <span className="settings-avatar">
                  {(profile?.display_name || profile?.username || 'M').slice(0, 1).toUpperCase()}
                </span>
              )}
            <div>
              <h3>{profile?.display_name || profile?.username || 'Profile unavailable'}</h3>
              <p>{profile?.username ? `@${profile.username}` : 'Username unavailable'}</p>
            </div>
          </div>
          <div className="settings-profile-preview">
            <span>Biography</span>
            <p>{profile?.bio || 'No biography has been added.'}</p>
          </div>
          <div className="settings-actions-card">
            <div>
              <h3>Edit your profile</h3>
              <p>Update your picture, display name, and biography.</p>
            </div>
            <button type="button" className="settings-primary-button" onClick={onEditProfile}>
              Edit profile
            </button>
          </div>
          <InfoCard title="Username and custom status">
            <p>
              Usernames cannot currently be changed after registration. Custom status messages are not
              supported yet.
            </p>
          </InfoCard>
        </div>
      )
    }

    if (visibleSection === 'appearance' || visibleSection === 'accessibility') {
      return (
        <>
          {visibleSection === 'appearance' && (
            <div className="settings-card settings-control-card">
              <SelectSetting
                label="Theme"
                description="Choose a dark, light, or device-matched appearance."
                value={preferences.theme}
                onChange={value => update('theme', value)}
                options={[
                  { value: 'dark', label: 'Dark' },
                  { value: 'light', label: 'Light' },
                  { value: 'system', label: 'Use system setting' },
                ]}
              />
              <div className="settings-field settings-accent-field">
                <span>
                  <strong>Accent colour</strong>
                  <small>Changes highlights and selected controls across Modular.</small>
                </span>
                <div className="settings-accent-options">
                  {accentPresets.map(accent => (
                    <button
                      type="button"
                      className="settings-accent-swatch"
                      key={accent.value}
                      style={{ backgroundColor: accent.value }}
                      aria-label={`${accent.label} accent`}
                      aria-pressed={preferences.accentColor === accent.value}
                      onClick={() => update('accentColor', accent.value)}
                    />
                  ))}
                  <label className="settings-custom-colour">
                    <input
                      type="color"
                      value={preferences.accentColor}
                      onChange={event => update('accentColor', event.target.value)}
                      aria-label="Custom accent colour"
                    />
                    <span>Custom</span>
                  </label>
                </div>
              </div>
              <SelectSetting
                label="Interface density"
                description="Adjust spacing across the chat interface."
                value={preferences.density}
                onChange={value => update('density', value)}
                options={[
                  { value: 'comfortable', label: 'Comfortable' },
                  { value: 'compact', label: 'Compact' },
                ]}
              />
            </div>
          )}
          {visibleSection === 'accessibility' && (
            <div className="settings-card settings-control-card">
              <SelectSetting
                label="Text scale"
                description="Increase or reduce chat text size."
                value={String(preferences.fontScale)}
                onChange={value => update('fontScale', Number(value))}
                options={[
                  { value: '0.9', label: '90%' },
                  { value: '1', label: '100%' },
                  { value: '1.1', label: '110%' },
                  { value: '1.2', label: '120%' },
                ]}
              />
              <ToggleSetting
                label="Reduced motion"
                description="Reduce interface transitions and decorative movement."
                checked={preferences.reducedMotion}
                onChange={value => update('reducedMotion', value)}
              />
              <ToggleSetting
                label="Higher contrast"
                description="Strengthen borders and text contrast."
                checked={preferences.highContrast}
                onChange={value => update('highContrast', value)}
              />
            </div>
          )}
          <p className="settings-save-state" role="status">
            {persistenceError || 'Appearance and accessibility changes save automatically on this device.'}
          </p>
        </>
      )
    }

    if (visibleSection === 'chat') {
      return (
        <>
          <div className="settings-card settings-control-card">
            <ToggleSetting
              label="Send with Enter"
              description="When off, use the Send button instead of pressing Enter."
              checked={preferences.sendWithEnter}
              onChange={value => update('sendWithEnter', value)}
            />
            <ToggleSetting
              label="Group consecutive messages"
              description="Visually group nearby messages from the same person."
              checked={preferences.groupMessages}
              onChange={value => update('groupMessages', value)}
            />
            <ToggleSetting
              label="Show timestamps"
              description="Display the time beside each message."
              checked={preferences.showTimestamps}
              onChange={value => update('showTimestamps', value)}
            />
            <ToggleSetting
              label="Show avatars"
              description="Display profile pictures beside messages."
              checked={preferences.showAvatars}
              onChange={value => update('showAvatars', value)}
            />
          </div>
          <InfoCard title="Text-only chat">
            <p>Link previews, autoplay media, emoji preferences, and typing indicators are not enabled in this chat yet.</p>
          </InfoCard>
          <p className="settings-save-state" role="status">
            {persistenceError || 'Chat display preferences save automatically on this device.'}
          </p>
        </>
      )
    }

    if (visibleSection === 'security') {
      return (
        <>
          <div className="settings-card settings-control-card">
            <div className="settings-card-heading">
              <div>
                <h3>Password</h3>
                <p>Choose a new password for this account.</p>
              </div>
            </div>
            <form className="settings-password-form" onSubmit={onChangePassword}>
              <label>
                New password
                <input
                  type="password"
                  value={newPassword}
                  onChange={event => setNewPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                  disabled={passwordBusy || securityBusy}
                />
              </label>
              <label>
                Confirm new password
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={event => setConfirmPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                  disabled={passwordBusy || securityBusy}
                />
              </label>
              {passwordError && <p className="settings-error" role="alert">{passwordError}</p>}
              {passwordNotice && <p className="settings-success" role="status">{passwordNotice}</p>}
              <button type="submit" className="settings-primary-button" disabled={passwordBusy || securityBusy}>
                {passwordBusy ? 'Updating...' : 'Change password'}
              </button>
            </form>
          </div>
          <div className="settings-actions-card">
            <div>
              <h3>Password reset email</h3>
              <p>Send a password reset link to {user?.email || 'your account email'}.</p>
            </div>
            <button type="button" className="settings-secondary-button" onClick={onResetPassword} disabled={securityBusy}>
              {securityBusy ? 'Sending...' : 'Send reset link'}
            </button>
          </div>
          {securityError && <p className="settings-error" role="alert">{securityError}</p>}
          {securityNotice && <p className="settings-success" role="status">{securityNotice}</p>}
          <div className="settings-actions-card">
            <div>
              <h3>Other sessions</h3>
              <p>Sign out other sessions while keeping this device signed in.</p>
            </div>
            {confirmOtherSessions ? (
              <div className="settings-confirm-actions">
                <button type="button" className="settings-secondary-button" onClick={() => setConfirmOtherSessions(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="settings-danger-button"
                  disabled={securityBusy}
                  onClick={async () => {
                    await onSignOutOthers()
                    setConfirmOtherSessions(false)
                  }}
                >
                  Confirm sign out
                </button>
              </div>
            ) : (
              <button type="button" className="settings-secondary-button" onClick={() => setConfirmOtherSessions(true)}>
                Sign out other sessions
              </button>
            )}
          </div>
          <InfoCard title="Security capabilities">
            <p>
              Email verification: {emailVerified ? 'verified' : 'not verified'}. Modular does not
              currently provide a session list, recent account activity, or two-factor authentication.
            </p>
          </InfoCard>
        </>
      )
    }

    if (visibleSection === 'notifications') {
      return (
        <InfoCard title="Notification preferences are not available yet" tone="notice">
          <p>
            Modular does not yet generate direct-message, friend-request, mention, or server-event
            notifications. No browser permission is requested from this screen.
          </p>
        </InfoCard>
      )
    }

    if (visibleSection === 'privacy') {
      return (
        <InfoCard title="Privacy controls are not available yet" tone="notice">
          <p>
            Friend requests, direct messages, read receipts, and block lists are not implemented, so
            Modular does not show controls that would not be enforced. Database access continues to
            rely on the existing Supabase security policies.
          </p>
        </InfoCard>
      )
    }

    if (visibleSection === 'server' && canManageServer) {
      return (
        <>
          <div className="settings-actions-card">
            <div>
              <h3>{workspace.selectedServer?.name || 'Current server'}</h3>
              <p>You are a {workspace.selectedServer?.role} and can manage this server.</p>
            </div>
            <button type="button" className="settings-primary-button" onClick={openServerSettings}>
              Open server settings
            </button>
          </div>
          <InfoCard title="Server controls">
            <p>
              Existing server settings and channel/member management are available to authorized
              managers. Invites, custom roles, bans, welcome messages, rules, and events are not
              currently available.
            </p>
          </InfoCard>
        </>
      )
    }

    if (visibleSection === 'language') {
      return (
        <div className="settings-card settings-control-card">
          <div className="settings-field settings-readonly-field">
            <span>
              <strong>Language</strong>
              <small>Only the English interface is currently supported.</small>
            </span>
            <span className="settings-readonly-value">English</span>
          </div>
          <div className="settings-field settings-readonly-field">
            <span>
              <strong>Time zone</strong>
              <small>Times follow the time zone configured on this device.</small>
            </span>
            <span className="settings-readonly-value">Device default</span>
          </div>
          <SelectSetting
            label="Time format"
            description="Choose how message timestamps appear."
            value={preferences.timeFormat}
            onChange={value => update('timeFormat', value)}
            options={[
              { value: 'system', label: 'Use device setting' },
              { value: '12h', label: '12-hour clock' },
              { value: '24h', label: '24-hour clock' },
            ]}
          />
          <p className="settings-save-state" role="status">
            {persistenceError || 'Time display preference saves automatically on this device.'}
          </p>
        </div>
      )
    }

    return (
      <>
        <div className="settings-card settings-about-card">
          <p className="settings-eyebrow">COMMUNITY CHAT, MADE MODULAR</p>
          <h3>Modular</h3>
          <p>A dark, community-focused chat platform built with React and Supabase.</p>
          <span className="settings-version">Version {packageInfo.version}</span>
        </div>
        <div className="settings-actions-card">
          <div>
            <h3>Report a problem</h3>
            <p>Send a bug report or review reports you have already submitted.</p>
          </div>
          <button type="button" className="settings-primary-button" onClick={openBugReports}>
            Open bug reports
          </button>
        </div>
        <InfoCard title="Help and legal information">
          <p>
            Help centre, terms of service, privacy policy, and community guidelines pages have not
            been published in Modular yet.
          </p>
        </InfoCard>
      </>
    )
  }

  return (
    <div className="settings-center-backdrop">
      <section className="settings-center" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header className="settings-center-header">
          <div>
            <p className="settings-eyebrow">MODULAR / PREFERENCES</p>
            <h1 id="settings-title">Settings</h1>
          </div>
          <button
            type="button"
            className="settings-close-button"
            aria-label="Close settings"
            onClick={closeSettings}
            disabled={passwordBusy || securityBusy}
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div className="settings-center-layout">
          <nav className="settings-navigation" aria-label="Settings sections">
            <label className="settings-search">
              <Icon name="search" />
              <input
                type="search"
                placeholder="Search settings..."
                value={search}
                onChange={event => changeSearch(event.target.value)}
                aria-label="Search settings"
              />
              {search && (
                <button type="button" aria-label="Clear settings search" onClick={() => setSearch('')}>
                  ×
                </button>
              )}
            </label>
            <div className="settings-navigation-list">
              {matches.map(section => (
                <button
                  className={`settings-navigation-item${visibleSection === section.id ? ' is-active' : ''}`}
                  type="button"
                  key={section.id}
                  aria-current={visibleSection === section.id ? 'page' : undefined}
                  onClick={() => setActiveSection(section.id)}
                >
                  <Icon name={section.icon} />
                  <span>
                    <strong>{section.label}</strong>
                    <small>{section.description}</small>
                  </span>
                </button>
              ))}
              {matches.length === 0 && (
                <div className="settings-search-empty" role="status">
                  <strong>No settings found</strong>
                  <span>Try a different name or description.</span>
                  <button type="button" onClick={() => setSearch('')}>Clear search</button>
                </div>
              )}
            </div>
            <div className="settings-navigation-footer">
              <span className="settings-nav-avatar">
                {(profile?.display_name || profile?.username || 'M').slice(0, 1).toUpperCase()}
              </span>
              <span><strong>{profile?.display_name || profile?.username || 'Modular member'}</strong><small>Personal settings</small></span>
            </div>
          </nav>
          <div className="settings-content" key={visibleSection}>
            <div className="settings-content-heading">
              <div>
                <p className="settings-eyebrow">SETTINGS</p>
                <h2>{active.label}</h2>
                <p>{active.description}</p>
              </div>
            </div>
            <div className="settings-section-body">{renderSection()}</div>
          </div>
        </div>
      </section>
    </div>
  )
}
