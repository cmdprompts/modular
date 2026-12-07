import { useEffect, useState } from 'react'
import { supabase } from './supabase'

export default function ServerInvitePage({ token, user }) {
  const [server, setServer] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    async function loadInvite() {
      setLoading(true)
      setError('')
      setServer(null)
      try {
        const { data, error: previewError } = await supabase.rpc('get_server_invite_preview', {
          p_token: token,
        })
        if (previewError) throw previewError
        const preview = Array.isArray(data) ? data[0] : data
        if (!preview) throw new Error('This invite is invalid, expired, revoked, or has reached its use limit.')
        if (active) setServer(preview)
      } catch (previewError) {
        if (active) setError(previewError.message || 'This invitation could not be loaded.')
      } finally {
        if (active) setLoading(false)
      }
    }
    loadInvite()
    return () => {
      active = false
    }
  }, [token])

  async function joinServer() {
    if (!user || !server || busy) return
    setBusy(true)
    setError('')
    try {
      const { data, error: joinError } = await supabase.rpc('join_server_with_invite', {
        p_token: token,
      })
      if (joinError) throw joinError
      const result = Array.isArray(data) ? data[0] : data
      if (!result?.server_id) throw new Error('The server could not be joined.')
      window.location.assign(`/?server=${encodeURIComponent(result.server_id)}`)
    } catch (joinError) {
      setError(joinError.message || 'The server could not be joined.')
    } finally {
      setBusy(false)
    }
  }

  if (!user) {
    return (
      <section className="invite-preview-card" aria-live="polite">
        <div className="invite-server-mark">{server?.name?.trim()?.[0]?.toUpperCase() || 'S'}</div>
        <div className="invite-preview-copy">
          <strong>{loading ? 'Checking invitation...' : server?.name || 'Server invitation'}</strong>
          <p>{loading ? 'Verifying this secure invite link.' : server?.description || 'Sign in or create an account to join this server.'}</p>
        </div>
        {error && <p className="invite-page-error" role="alert">{error}</p>}
      </section>
    )
  }

  return (
    <main className="invite-screen">
      <section className="invite-page-card">
        <div className="welcome-logo auth-logo">M</div>
        <p className="page-eyebrow">SERVER INVITATION</p>
        <div className="invite-server-mark invite-server-mark-large">
          {server?.name?.trim()?.[0]?.toUpperCase() || 'S'}
        </div>
        <h1>{loading ? 'Checking invitation...' : server?.name || 'Invitation unavailable'}</h1>
        <p>{server?.description || (loading ? 'Verifying this secure invite link.' : 'This link can no longer be used.')}</p>
        {error && <p className="invite-page-error" role="alert">{error}</p>}
        {!loading && server && (
          <button className="primary-button" type="button" onClick={joinServer} disabled={busy}>
            {busy ? 'Joining...' : 'Join server'}
          </button>
        )}
      </section>
    </main>
  )
}
