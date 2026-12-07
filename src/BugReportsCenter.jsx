import { useEffect, useMemo, useRef, useState } from 'react'
import packageInfo from '../package.json'
import { supabase } from './supabase'
import './BugReports.css'

const bugCategories = [
  ['authentication', 'Login and authentication'],
  ['profiles', 'Profiles and accounts'],
  ['servers', 'Servers and channels'],
  ['messaging', 'Messaging'],
  ['notifications', 'Notifications'],
  ['uploads', 'Images and uploads'],
  ['interface', 'User interface and design'],
  ['performance', 'Performance'],
  ['other', 'Other'],
]

const severities = [
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['critical', 'Critical'],
]

const statuses = [
  ['new', 'New'],
  ['under_review', 'Under review'],
  ['investigating', 'Investigating'],
  ['confirmed', 'Confirmed'],
  ['in_progress', 'In progress'],
  ['fixed', 'Fixed'],
  ['closed', 'Closed'],
  ['cannot_reproduce', 'Cannot reproduce'],
]

const emptyDraft = {
  title: '',
  description: '',
  steps: '',
  expected: '',
  actual: '',
  category: 'other',
  severity: 'medium',
}

function friendlyError(error) {
  const message = typeof error?.message === 'string' ? error.message : ''
  const lowerMessage = message.toLowerCase()
  if (
    ['PGRST202', 'PGRST205', '42P01'].includes(error?.code)
    || (
      lowerMessage.includes('is_modular_admin')
      && lowerMessage.includes('schema cache')
    )
    || (
      lowerMessage.includes('bug_reports')
      && lowerMessage.includes('does not exist')
    )
  ) {
    return 'Bug reporting is not set up in Supabase yet. Apply the server-foundation and owner/bug-reporting migrations, then retry.'
  }
  if (message) return message
  return 'The bug-report request failed. Please try again.'
}

function statusLabel(status) {
  return statuses.find(([value]) => value === status)?.[1] || status
}

function categoryLabel(category) {
  return bugCategories.find(([value]) => value === category)?.[1] || category
}

function dateLabel(value) {
  const date = new Date(value)
  return Number.isFinite(date.getTime())
    ? date.toLocaleString()
    : 'Date unavailable'
}

function reportIdKey(value) {
  return value === null || value === undefined ? '' : String(value)
}

function BugReportsCenter({ userId, onClose }) {
  const [activeTab, setActiveTab] = useState('submit')
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [deletingReport, setDeletingReport] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reports, setReports] = useState([])
  const [notifications, setNotifications] = useState([])
  const [selectedReportId, setSelectedReportId] = useState('')
  const [comments, setComments] = useState([])
  const [statusHistory, setStatusHistory] = useState([])
  const [adminNotes, setAdminNotes] = useState([])
  const [detailsReportId, setDetailsReportId] = useState('')
  const [attachmentUrl, setAttachmentUrl] = useState('')
  const [draft, setDraft] = useState(emptyDraft)
  const [attachment, setAttachment] = useState(null)
  const [attachmentPreview, setAttachmentPreview] = useState('')
  const attachmentPreviewUrlRef = useRef('')
  const [search, setSearch] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const [filterCategory, setFilterCategory] = useState('')
  const [filterSeverity, setFilterSeverity] = useState('')
  const [sortOldestFirst, setSortOldestFirst] = useState(false)
  const [commentDraft, setCommentDraft] = useState('')
  const [adminNoteDraft, setAdminNoteDraft] = useState('')

  const selectedReport = reports.find(report => reportIdKey(report.id) === selectedReportId) || null
  const unreadCount = notifications.filter(notification => !notification.read_at).length
  const detailsAreCurrent = selectedReport
    && detailsReportId === reportIdKey(selectedReport.id)
  const visibleComments = detailsAreCurrent ? comments : []
  const visibleStatusHistory = detailsAreCurrent ? statusHistory : []
  const visibleAdminNotes = detailsAreCurrent ? adminNotes : []
  const visibleAttachmentUrl = detailsAreCurrent ? attachmentUrl : ''

  const visibleReports = useMemo(() => {
    const query = search.trim().toLowerCase()
    return [...reports]
      .filter(report => !filterStatus || report.status === filterStatus)
      .filter(report => !filterCategory || report.category === filterCategory)
      .filter(report => !filterSeverity || report.severity === filterSeverity)
      .filter(report => (
        !query
        || report.title.toLowerCase().includes(query)
        || report.description.toLowerCase().includes(query)
      ))
      .sort((first, second) => {
        const difference = Date.parse(first.created_at) - Date.parse(second.created_at)
        return sortOldestFirst ? difference : -difference
      })
  }, [reports, search, filterStatus, filterCategory, filterSeverity, sortOldestFirst])

  useEffect(() => () => {
    if (attachmentPreviewUrlRef.current) {
      URL.revokeObjectURL(attachmentPreviewUrlRef.current)
    }
  }, [])

  useEffect(() => {
    let active = true

    async function loadCenter() {
      setLoading(true)
      setError('')
      try {
        const { data: adminResult, error: adminError } = await supabase.rpc('is_modular_admin')
        if (adminError) throw adminError
        const admin = adminResult === true
        if (!active) return
        setIsAdmin(admin)

        let reportQuery = supabase
          .from('bug_reports')
          .select('*')
          .order('created_at', { ascending: false })
        if (!admin) reportQuery = reportQuery.eq('reporter_id', userId)
        const { data: reportRows, error: reportsError } = await reportQuery
        if (reportsError) throw reportsError

        let notificationRows = []
        if (admin) {
          const { data, error: notificationError } = await supabase
            .from('bug_report_notifications')
            .select('id, report_id, event_type, created_at, read_at')
            .eq('recipient_id', userId)
            .order('created_at', { ascending: false })
            .limit(50)
          if (notificationError) throw notificationError
          notificationRows = data || []
        }

        if (!active) return
        setReports(reportRows || [])
        setNotifications(notificationRows)
        setSelectedReportId(current => (
          current && reportRows?.some(report => reportIdKey(report.id) === current)
            ? current
            : reportIdKey(reportRows?.[0]?.id)
        ))
      } catch (loadError) {
        if (active) setError(friendlyError(loadError))
      } finally {
        if (active) setLoading(false)
      }
    }

    void loadCenter()
    return () => {
      active = false
    }
  }, [userId])

  useEffect(() => {
    if (!selectedReport || loading) return undefined

    let active = true
    async function loadReportDetails() {
      setError('')
      try {
        const [commentResult, historyResult] = await Promise.all([
          supabase
            .from('bug_report_comments')
            .select('id, author_id, body, is_internal, created_at')
            .eq('report_id', selectedReport.id)
            .order('created_at', { ascending: true }),
          supabase
            .from('bug_report_status_history')
            .select('id, old_status, new_status, changed_by, created_at')
            .eq('report_id', selectedReport.id)
            .order('created_at', { ascending: true }),
        ])
        if (commentResult.error) throw commentResult.error
        if (historyResult.error) throw historyResult.error

        let noteRows = []
        if (isAdmin) {
          const { data, error: notesError } = await supabase
            .from('bug_report_admin_notes')
            .select('id, author_id, body, created_at')
            .eq('report_id', selectedReport.id)
            .order('created_at', { ascending: true })
          if (notesError) throw notesError
          noteRows = data || []
        }

        let signedAttachmentUrl = ''
        if (selectedReport.attachment_path) {
          const { data, error: attachmentError } = await supabase.storage
            .from('modular-bug-reports')
            .createSignedUrl(selectedReport.attachment_path, 3600)
          if (attachmentError) throw attachmentError
          signedAttachmentUrl = data.signedUrl
        }

        if (!active) return
        setComments(commentResult.data || [])
        setStatusHistory(historyResult.data || [])
        setAdminNotes(noteRows)
        setAttachmentUrl(signedAttachmentUrl)
        setDetailsReportId(reportIdKey(selectedReport.id))
      } catch (detailError) {
        if (active) setError(friendlyError(detailError))
      }
    }

    void loadReportDetails()
    return () => {
      active = false
    }
  }, [selectedReport, isAdmin, loading])

  async function reloadReports() {
    let query = supabase
      .from('bug_reports')
      .select('*')
      .order('created_at', { ascending: false })
    if (!isAdmin) query = query.eq('reporter_id', userId)
    const { data, error: reloadError } = await query
    if (reloadError) throw reloadError
    setReports(data || [])
  }

  function updateDraft(field, value) {
    setDraft(previous => ({ ...previous, [field]: value }))
  }

  function selectAttachment(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Attach a JPG, PNG, or WebP screenshot.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Screenshots must be 5 MB or smaller.')
      return
    }
    setError('')
    if (attachmentPreviewUrlRef.current) {
      URL.revokeObjectURL(attachmentPreviewUrlRef.current)
    }
    attachmentPreviewUrlRef.current = URL.createObjectURL(file)
    setAttachmentPreview(attachmentPreviewUrlRef.current)
    setAttachment(file)
  }

  function clearAttachment() {
    if (attachmentPreviewUrlRef.current) {
      URL.revokeObjectURL(attachmentPreviewUrlRef.current)
      attachmentPreviewUrlRef.current = ''
    }
    setAttachmentPreview('')
    setAttachment(null)
  }

  async function submitReport(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    const extension = attachment?.type === 'image/jpeg'
      ? 'jpg'
      : attachment?.type === 'image/png'
        ? 'png'
        : 'webp'

    try {
      const { data: insertedReport, error: insertError } = await supabase
        .from('bug_reports')
        .insert({
          reporter_id: userId,
          title: draft.title.trim(),
          description: draft.description.trim(),
          steps_to_reproduce: draft.steps.trim(),
          expected_behavior: draft.expected.trim(),
          actual_behavior: draft.actual.trim(),
          category: draft.category,
          severity: draft.severity,
          attachment_path: null,
          app_version: packageInfo.version,
          browser_info: navigator.userAgent.slice(0, 1000),
        })
        .select('id')
        .single()
      if (insertError) throw insertError

      let attachmentWarning = ''
      if (attachment) {
        const reportId = reportIdKey(insertedReport?.id)
        if (!reportId) throw new Error('The report was saved, but its database ID was not returned.')
        const attachmentPath = `${userId}/${reportId}/${reportId}.${extension}`
        const { error: pathError } = await supabase
          .from('bug_reports')
          .update({ attachment_path: attachmentPath })
          .eq('id', insertedReport.id)

        if (pathError) {
          attachmentWarning = ` The report was saved, but the screenshot could not be attached: ${friendlyError(pathError)}`
        } else {
          const { error: uploadError } = await supabase.storage
            .from('modular-bug-reports')
            .upload(attachmentPath, attachment, {
              contentType: attachment.type,
              upsert: false,
            })

          if (uploadError) {
            const { error: removeError } = await supabase.storage
              .from('modular-bug-reports')
              .remove([attachmentPath])
            const { error: clearPathError } = await supabase
              .from('bug_reports')
              .update({ attachment_path: null })
              .eq('id', insertedReport.id)
            const cleanupErrors = [removeError, clearPathError].filter(Boolean)
            const cleanupNotice = cleanupErrors.length
              ? ` Cleanup also failed: ${cleanupErrors.map(friendlyError).join('; ')}`
              : ''
            attachmentWarning = ` The report was saved, but the screenshot could not be uploaded: ${friendlyError(uploadError)}.${cleanupNotice}`
          }
        }
      }

      await reloadReports()
      setSelectedReportId(reportIdKey(insertedReport.id))
      setActiveTab('mine')
      setDraft(emptyDraft)
      clearAttachment()
      setNotice(`Your report was submitted.${attachmentWarning}`)
    } catch (submitError) {
      setError(friendlyError(submitError))
    } finally {
      setBusy(false)
    }
  }

  async function updateReportField(field, value) {
    if (!selectedReport || !isAdmin) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { error: updateError } = await supabase
        .from('bug_reports')
        .update({ [field]: value })
        .eq('id', selectedReport.id)
      if (updateError) throw updateError
      await reloadReports()
      setNotice(
        field === 'status'
          ? 'Report status updated.'
          : field === 'severity'
            ? 'Report severity updated.'
            : 'Duplicate report details updated.'
      )
    } catch (updateError) {
      setError(friendlyError(updateError))
    } finally {
      setBusy(false)
    }
  }

  async function deleteReport() {
    if (!selectedReport || !isAdmin || busy) return

    const reportToDelete = selectedReport
    const reportKey = reportIdKey(reportToDelete.id)
    const relatedData = 'This also permanently removes its comments, admin notes, status history, and notifications.'
    const attachmentNotice = reportToDelete.attachment_path
      ? ' Its attached screenshot will also be removed.'
      : ''
    if (!window.confirm(
      `Permanently delete "${reportToDelete.title}"? ${relatedData}${attachmentNotice} This cannot be undone.`
    )) return

    setBusy(true)
    setDeletingReport(true)
    setError('')
    setNotice('')
    try {
      const { data: deletedRows, error: deleteError } = await supabase
        .from('bug_reports')
        .delete()
        .eq('id', reportToDelete.id)
        .select('id')
      if (deleteError) throw deleteError
      if (!deletedRows?.some(report => reportIdKey(report.id) === reportKey)) {
        throw new Error('The report was not deleted. Refresh the dashboard and try again.')
      }

      const remainingReports = reports.filter(report => reportIdKey(report.id) !== reportKey)
      setReports(remainingReports)
      setSelectedReportId(current => (
        current === reportKey ? reportIdKey(remainingReports[0]?.id) : current
      ))
      setDetailsReportId('')
      setComments([])
      setStatusHistory([])
      setAdminNotes([])
      setAttachmentUrl('')
      setCommentDraft('')
      setAdminNoteDraft('')
      setNotice('Report permanently deleted.')

      if (reportToDelete.attachment_path) {
        const { error: attachmentDeleteError } = await supabase.storage
          .from('modular-bug-reports')
          .remove([reportToDelete.attachment_path])
        if (attachmentDeleteError) {
          setError(
            `The report was deleted, but its screenshot could not be removed from private storage: ${friendlyError(attachmentDeleteError)}`
          )
        }
      }
    } catch (deleteError) {
      setError(friendlyError(deleteError))
    } finally {
      setDeletingReport(false)
      setBusy(false)
    }
  }

  async function addComment(event) {
    event.preventDefault()
    if (!selectedReport || !commentDraft.trim()) return
    setBusy(true)
    setError('')
    try {
      const { error: insertError } = await supabase
        .from('bug_report_comments')
        .insert({
          report_id: selectedReport.id,
          author_id: userId,
          body: commentDraft.trim(),
          is_internal: false,
        })
      if (insertError) throw insertError
      setCommentDraft('')
      const { data, error: commentsError } = await supabase
        .from('bug_report_comments')
        .select('id, author_id, body, is_internal, created_at')
        .eq('report_id', selectedReport.id)
        .order('created_at', { ascending: true })
      if (commentsError) throw commentsError
      setComments(data || [])
      setDetailsReportId(reportIdKey(selectedReport.id))
    } catch (commentError) {
      setError(friendlyError(commentError))
    } finally {
      setBusy(false)
    }
  }

  async function addAdminNote(event) {
    event.preventDefault()
    if (!selectedReport || !adminNoteDraft.trim() || !isAdmin) return
    setBusy(true)
    setError('')
    try {
      const { error: insertError } = await supabase
        .from('bug_report_admin_notes')
        .insert({
          report_id: selectedReport.id,
          author_id: userId,
          body: adminNoteDraft.trim(),
        })
      if (insertError) throw insertError
      const { data, error: notesError } = await supabase
        .from('bug_report_admin_notes')
        .select('id, author_id, body, created_at')
        .eq('report_id', selectedReport.id)
        .order('created_at', { ascending: true })
      if (notesError) throw notesError
      setAdminNotes(data || [])
      setDetailsReportId(reportIdKey(selectedReport.id))
      setAdminNoteDraft('')
    } catch (noteError) {
      setError(friendlyError(noteError))
    } finally {
      setBusy(false)
    }
  }

  async function markNotificationsRead() {
    setBusy(true)
    setError('')
    try {
      const { error: updateError } = await supabase
        .from('bug_report_notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('recipient_id', userId)
        .is('read_at', null)
      if (updateError) throw updateError
      setNotifications(previous => previous.map(item => (
        item.read_at ? item : { ...item, read_at: new Date().toISOString() }
      )))
    } catch (notificationError) {
      setError(friendlyError(notificationError))
    } finally {
      setBusy(false)
    }
  }

  async function markNotificationRead(notification) {
    if (notification.read_at) return
    try {
      const readAt = new Date().toISOString()
      const { error: updateError } = await supabase
        .from('bug_report_notifications')
        .update({ read_at: readAt })
        .eq('id', notification.id)
        .eq('recipient_id', userId)
      if (updateError) throw updateError
      setNotifications(previous => previous.map(item => (
        item.id === notification.id ? { ...item, read_at: readAt } : item
      )))
    } catch (notificationError) {
      setError(friendlyError(notificationError))
    }
  }

  return (
    <div className="modal-backdrop bug-center-backdrop">
      <section
        className="bug-center-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bug-center-title"
      >
        <header className="bug-center-header">
          <div>
            <p className="page-eyebrow">MODULAR SUPPORT</p>
            <h2 id="bug-center-title">Bug reports</h2>
            <p>Report a problem or follow the progress of a report.</p>
          </div>
          <button className="icon-button" type="button" aria-label="Close bug reports" onClick={onClose}>×</button>
        </header>

        <nav className="bug-center-tabs" aria-label="Bug report sections">
          <button
            className={activeTab === 'submit' ? 'active' : ''}
            type="button"
            onClick={() => setActiveTab('submit')}
          >
            Report a bug
          </button>
          <button
            className={activeTab === 'mine' ? 'active' : ''}
            type="button"
            onClick={() => setActiveTab('mine')}
          >
            My reports
          </button>
          {isAdmin && (
            <button
              className={activeTab === 'admin' ? 'active' : ''}
              type="button"
              onClick={() => setActiveTab('admin')}
            >
              Admin dashboard
              {unreadCount > 0 && <span className="bug-unread-count">{unreadCount}</span>}
            </button>
          )}
        </nav>

        {error && <p className="bug-center-error" role="alert">{error}</p>}
        {notice && <p className="bug-center-notice" role="status">{notice}</p>}
        {loading ? (
          <div className="bug-center-loading" role="status">
            <span className="loading-spinner" aria-hidden="true" />
            Loading bug reports...
          </div>
        ) : activeTab === 'submit' ? (
          <form className="bug-report-form" onSubmit={submitReport}>
            <div className="bug-form-grid">
              <label>
                Title
                <input
                  value={draft.title}
                  onChange={event => updateDraft('title', event.target.value)}
                  minLength={5}
                  maxLength={120}
                  required
                  disabled={busy}
                />
              </label>
              <label>
                Category
                <select
                  value={draft.category}
                  onChange={event => updateDraft('category', event.target.value)}
                  disabled={busy}
                >
                  {bugCategories.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                </select>
              </label>
              <label>
                Suggested severity
                <select
                  value={draft.severity}
                  onChange={event => updateDraft('severity', event.target.value)}
                  disabled={busy}
                >
                  {severities.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                </select>
              </label>
            </div>
            <label>
              What happened?
              <textarea
                value={draft.description}
                onChange={event => updateDraft('description', event.target.value)}
                minLength={10}
                maxLength={5000}
                rows={4}
                required
                disabled={busy}
              />
            </label>
            <label>
              Steps to reproduce
              <textarea
                value={draft.steps}
                onChange={event => updateDraft('steps', event.target.value)}
                maxLength={5000}
                rows={3}
                disabled={busy}
              />
            </label>
            <div className="bug-form-grid">
              <label>
                Expected behaviour
                <textarea
                  value={draft.expected}
                  onChange={event => updateDraft('expected', event.target.value)}
                  maxLength={2000}
                  rows={3}
                  disabled={busy}
                />
              </label>
              <label>
                Actual behaviour
                <textarea
                  value={draft.actual}
                  onChange={event => updateDraft('actual', event.target.value)}
                  maxLength={2000}
                  rows={3}
                  disabled={busy}
                />
              </label>
            </div>
            <div className="bug-attachment-field">
              <label>
                Screenshot (optional, JPG/PNG/WebP, up to 5 MB)
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={selectAttachment}
                  disabled={busy}
                />
              </label>
              {attachmentPreview && (
                <div className="bug-attachment-preview">
                  <img src={attachmentPreview} alt="Screenshot preview" />
                  <button className="text-button" type="button" onClick={clearAttachment} disabled={busy}>
                    Remove screenshot
                  </button>
                </div>
              )}
            </div>
            <p className="bug-privacy-note">
              Modular includes the app version and browser user-agent only. Do not include passwords,
              private messages, authentication tokens, or secret keys.
            </p>
            <div className="dialog-actions">
              <button className="secondary-button" type="button" onClick={onClose} disabled={busy}>Cancel</button>
              <button className="primary-button" type="submit" disabled={busy}>
                {busy ? 'Submitting...' : 'Submit report'}
              </button>
            </div>
          </form>
        ) : (
          <div className="bug-report-workspace">
            <div className="bug-report-list-panel">
              {activeTab === 'admin' && (
                <div className="bug-notifications">
                  <div>
                    <strong>Administrator notifications</strong>
                    <span>{unreadCount} unread</span>
                  </div>
                  <button
                    className="text-button"
                    type="button"
                    onClick={markNotificationsRead}
                    disabled={busy || unreadCount === 0}
                  >
                    Mark all read
                  </button>
                </div>
              )}
              {activeTab === 'admin' && notifications.length > 0 && (
                <div className="bug-notification-list" aria-label="Recent administrator notifications">
                  {notifications.slice(0, 6).map(notification => {
                    const report = reports.find(
                      item => reportIdKey(item.id) === reportIdKey(notification.report_id)
                    )
                    return (
                      <button
                        className={`bug-notification-item${notification.read_at ? '' : ' unread'}`}
                        key={notification.id}
                        type="button"
                        onClick={() => {
                          setSelectedReportId(reportIdKey(notification.report_id))
                          if (!notification.read_at) {
                            void markNotificationRead(notification)
                          }
                        }}
                      >
                        <strong>{report?.title || 'Report update'}</strong>
                        <small>
                          {notification.event_type.replace(/_/g, ' ')} · {dateLabel(notification.created_at)}
                        </small>
                      </button>
                    )
                  })}
                </div>
              )}
              {activeTab === 'admin' && (
                <div className="bug-report-filters">
                  <input
                    type="search"
                    placeholder="Search reports"
                    aria-label="Search bug reports"
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                  />
                  <select value={filterStatus} aria-label="Filter by status" onChange={event => setFilterStatus(event.target.value)}>
                    <option value="">All statuses</option>
                    {statuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  <select value={filterCategory} aria-label="Filter by category" onChange={event => setFilterCategory(event.target.value)}>
                    <option value="">All categories</option>
                    {bugCategories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  <select value={filterSeverity} aria-label="Filter by severity" onChange={event => setFilterSeverity(event.target.value)}>
                    <option value="">All severities</option>
                    {severities.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  <button className="text-button" type="button" onClick={() => setSortOldestFirst(value => !value)}>
                    {sortOldestFirst ? 'Oldest first' : 'Newest first'}
                  </button>
                </div>
              )}
              {loading ? (
                <p className="bug-list-empty">Loading reports...</p>
              ) : visibleReports.length === 0 ? (
                <p className="bug-list-empty">
                  {activeTab === 'mine' ? 'You have not submitted any reports yet.' : 'No reports match these filters.'}
                </p>
              ) : visibleReports.map(report => (
                <button
                  className={`bug-report-list-item${selectedReportId === reportIdKey(report.id) ? ' selected' : ''}`}
                  key={report.id}
                  type="button"
                  onClick={() => setSelectedReportId(reportIdKey(report.id))}
                >
                  <span className={`bug-status-dot status-${report.status}`} aria-hidden="true" />
                  <span className="bug-report-list-copy">
                    <strong>{report.title}</strong>
                    <small>{categoryLabel(report.category)} · {dateLabel(report.created_at)}</small>
                  </span>
                  <span className={`bug-severity severity-${report.severity}`}>{report.severity}</span>
                  {report.is_duplicate && <span className="bug-duplicate-label">Duplicate</span>}
                </button>
              ))}
            </div>

            <article className="bug-report-detail">
              {!selectedReport ? (
                <p className="bug-list-empty">Select a report to see its details.</p>
              ) : (
                <>
                  <div className="bug-detail-heading">
                    <div>
                      <p className="page-eyebrow">{categoryLabel(selectedReport.category)}</p>
                      <h3>{selectedReport.title}</h3>
                      <p>Submitted {dateLabel(selectedReport.created_at)}</p>
                    </div>
                    <span className={`bug-status-pill status-${selectedReport.status}`}>{statusLabel(selectedReport.status)}</span>
                  </div>
                  <div className="bug-detail-controls">
                    {isAdmin ? (
                      <>
                        <label>
                          Status
                          <select
                            value={selectedReport.status}
                            onChange={event => updateReportField('status', event.target.value)}
                            disabled={busy}
                          >
                            {statuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                          </select>
                        </label>
                        <label>
                          Severity
                          <select
                            value={selectedReport.severity}
                            onChange={event => updateReportField('severity', event.target.value)}
                            disabled={busy}
                          >
                            {severities.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                          </select>
                        </label>
                        <label className="bug-duplicate-toggle">
                          <input
                            type="checkbox"
                            checked={selectedReport.is_duplicate}
                            onChange={event => updateReportField('is_duplicate', event.target.checked)}
                            disabled={busy}
                          />
                          Duplicate
                        </label>
                        {selectedReport.is_duplicate && (
                          <label>
                            Duplicate of
                            <select
                              value={selectedReport.duplicate_of || ''}
                              onChange={event => updateReportField('duplicate_of', event.target.value || null)}
                              disabled={busy}
                            >
                              <option value="">No linked report</option>
                              {reports
                                .filter(report => reportIdKey(report.id) !== reportIdKey(selectedReport.id))
                                .map(report => <option value={report.id} key={report.id}>{report.title}</option>)}
                            </select>
                          </label>
                        )}
                        <button
                          className="bug-delete-button"
                          type="button"
                          onClick={deleteReport}
                          disabled={busy}
                          aria-label={`Permanently delete report: ${selectedReport.title}`}
                        >
                          {deletingReport ? 'Deleting...' : 'Delete report'}
                        </button>
                      </>
                    ) : (
                      <p>
                        Status: <strong>{statusLabel(selectedReport.status)}</strong>
                        <span> · Severity: <strong>{selectedReport.severity}</strong></span>
                      </p>
                    )}
                  </div>
                  <div className="bug-detail-scroll">
                    <section className="bug-detail-section">
                      <h4>Description</h4>
                      <p>{selectedReport.description}</p>
                    </section>
                    {selectedReport.steps_to_reproduce && (
                      <section className="bug-detail-section">
                        <h4>Steps to reproduce</h4>
                        <p>{selectedReport.steps_to_reproduce}</p>
                      </section>
                    )}
                    <div className="bug-form-grid bug-detail-expectations">
                      {selectedReport.expected_behavior && (
                        <section className="bug-detail-section">
                          <h4>Expected behaviour</h4>
                          <p>{selectedReport.expected_behavior}</p>
                        </section>
                      )}
                      {selectedReport.actual_behavior && (
                        <section className="bug-detail-section">
                          <h4>Actual behaviour</h4>
                          <p>{selectedReport.actual_behavior}</p>
                        </section>
                      )}
                    </div>
                    <p className="bug-detail-meta">
                      App {selectedReport.app_version} · {selectedReport.browser_info || 'Browser information unavailable'}
                    </p>
                    {visibleAttachmentUrl && (
                      <a className="bug-attachment-link" href={visibleAttachmentUrl} target="_blank" rel="noreferrer">
                        <img src={visibleAttachmentUrl} alt="Screenshot attached to this report" />
                        <span>Open attached screenshot</span>
                      </a>
                    )}
                    <section className="bug-detail-section">
                      <h4>Status history</h4>
                      {visibleStatusHistory.length === 0
                        ? <p>No status changes recorded.</p>
                        : visibleStatusHistory.map(item => (
                          <p className="bug-history-item" key={item.id}>
                            {item.old_status
                              ? `${statusLabel(item.old_status)} → ${statusLabel(item.new_status)}`
                              : `Report submitted · ${statusLabel(item.new_status)}`}
                            <time>{dateLabel(item.created_at)}</time>
                          </p>
                        ))}
                    </section>
                    {isAdmin && (
                      <section className="bug-detail-section bug-private-notes">
                        <h4>Internal admin notes</h4>
                        {visibleAdminNotes.map(note => (
                          <p className="bug-note-item" key={note.id}>
                            {note.body}<time>{dateLabel(note.created_at)}</time>
                          </p>
                        ))}
                        <form className="bug-inline-form" onSubmit={addAdminNote}>
                          <textarea
                            value={adminNoteDraft}
                            onChange={event => setAdminNoteDraft(event.target.value)}
                            maxLength={3000}
                            rows={2}
                            placeholder="Add a private note for administrators"
                            aria-label="Private administrator note"
                            required
                            disabled={busy}
                          />
                          <button className="secondary-button" type="submit" disabled={busy}>Add note</button>
                        </form>
                      </section>
                    )}
                    <section className="bug-detail-section">
                      <h4>Updates and responses</h4>
                      {visibleComments.length === 0
                        ? <p>No updates yet.</p>
                        : visibleComments.map(comment => (
                          <p className="bug-comment-item" key={comment.id}>
                            {comment.body}
                            <time>{dateLabel(comment.created_at)}</time>
                          </p>
                        ))}
                      <form className="bug-inline-form" onSubmit={addComment}>
                        <textarea
                          value={commentDraft}
                          onChange={event => setCommentDraft(event.target.value)}
                          maxLength={3000}
                          rows={2}
                          placeholder="Add information or a response"
                          aria-label="Add report information"
                          required
                          disabled={busy}
                        />
                        <button className="secondary-button" type="submit" disabled={busy}>Add update</button>
                      </form>
                    </section>
                    <p className="bug-detail-meta">Last updated {dateLabel(selectedReport.updated_at)}</p>
                  </div>
                </>
              )}
            </article>
          </div>
        )}
      </section>
    </div>
  )
}

export default BugReportsCenter
