'use client'
/**
 * EmailSender.tsx — Gửi hóa đơn qua email bằng API /api/mail/invoice (SMTP của máy chủ).
 * Nếu máy chủ chưa cấu hình SMTP, cho phép mở ứng dụng email trên máy với nội dung tóm tắt.
 */
import { FormEvent, useState } from 'react'
import { Button, Icon } from './App'
import { api, ApiError, errorMessage } from '@/lib/api'

interface EmailSenderProps {
  invoiceId: string
  /** Nội dung hóa đơn dạng HTML (dùng cùng mẫu in) */
  html: string
  /** Tóm tắt dạng văn bản, dùng khi phải mở ứng dụng email trên máy */
  summary: string
  customerEmail?: string
  customerName?: string
  onClose: () => void
  onSent: () => void
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

export function EmailSender({ invoiceId, html, summary, customerEmail = '', customerName = '', onClose, onSent }: EmailSenderProps) {
  const [sending, setSending] = useState(false)
  const [step, setStep] = useState<'form' | 'sent'>('form')
  const [error, setError] = useState('')
  const [fallback, setFallback] = useState<{ to: string; subject: string; body: string } | null>(null)
  const [sentTo, setSentTo] = useState('')

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(''); setFallback(null)
    const data = new FormData(e.currentTarget)
    const to = String(data.get('email') || '').trim()
    const subject = String(data.get('subject') || '').trim()
    const note = String(data.get('note') || '').trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { setError('Địa chỉ email không hợp lệ.'); return }
    // Bỏ ảnh nhúng để email nhẹ, thêm lời nhắn của nhân viên lên đầu
    const body = `${note ? `<p style="font-family:Arial,sans-serif">${escapeHtml(note).replace(/\n/g, '<br>')}</p>` : ''}${html.replace(/<img[^>]*>/g, '')}`
    setSending(true)
    try {
      await api('/mail/invoice', { body: { to, subject, html: body } })
      setSentTo(to); setStep('sent')
    } catch (reason) {
      setError(errorMessage(reason, 'Không gửi được email.'))
      if (reason instanceof ApiError && reason.status === 503) setFallback({ to, subject, body: `${note ? note + '\n\n' : ''}${summary}` })
    } finally { setSending(false) }
  }

  return (
    <div className="dialog-layer" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section className="dialog email-sender-dialog" role="dialog" aria-modal="true">
        <div className="dialog__header">
          <div>
            <div className="eyebrow">GỬI HÓA ĐƠN</div>
            <h2>Gửi hóa đơn qua Email</h2>
            <p>Nội dung hóa đơn <strong>{invoiceId}</strong> được gửi từ máy chủ PHARMASOFT.</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Đóng"><Icon name="close" /></button>
        </div>

        {step === 'form' ? (
          <form onSubmit={handleSubmit}>
            <div className="form-grid" style={{ gap: '14px' }}>
              <label className="field field--wide">
                <span>Địa chỉ email nhận <b>*</b></span>
                <input name="email" type="email" defaultValue={customerEmail} placeholder="khachhang@email.com" autoFocus required />
              </label>
              <label className="field field--wide">
                <span>Tiêu đề email</span>
                <input name="subject" defaultValue={`[PHARMASOFT] Hóa đơn ${invoiceId}${customerName ? ` — ${customerName}` : ''}`} />
              </label>
              <label className="field field--wide">
                <span>Ghi chú thêm (tùy chọn)</span>
                <textarea name="note" rows={3} placeholder="Thêm ghi chú cá nhân cho khách hàng..." style={{ resize: 'vertical', minHeight: 70 }} />
              </label>
              {error && <div className="auth-alert field--wide"><Icon name="help" /><div><strong>Chưa gửi được</strong><span>{error}</span></div></div>}
              {fallback && <div className="email-preview-note field--wide" style={{ display: 'flex', gap: 8, alignItems: 'center', background: '#f7fbf8', border: '1px solid #d1ead9', borderRadius: 8, padding: '10px 12px', fontSize: 12, color: '#536159' }}>
                <Icon name="file" size={15} /><span style={{ flex: 1 }}>Bạn có thể gửi bằng ứng dụng email trên máy này với nội dung tóm tắt hóa đơn.</span>
                <a className="button button--secondary" href={`mailto:${encodeURIComponent(fallback.to)}?subject=${encodeURIComponent(fallback.subject)}&body=${encodeURIComponent(fallback.body)}`} onClick={() => onSent()}>Mở ứng dụng email</a>
              </div>}
            </div>
            <div className="dialog__footer">
              <Button variant="secondary" onClick={onClose}>Hủy bỏ</Button>
              <Button type="submit" icon="download" disabled={sending}>{sending ? 'Đang gửi...' : 'Gửi email'}</Button>
            </div>
          </form>
        ) : (
          <div style={{ textAlign: 'center', padding: '32px 20px' }}>
            <div style={{ width: 60, height: 60, borderRadius: '50%', background: '#e8f5e9', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px', color: '#16834a' }}><Icon name="check" size={28} /></div>
            <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>Gửi thành công!</h3>
            <p style={{ color: '#7d8b83', fontSize: 12, margin: '0 0 24px' }}>Hóa đơn <strong>{invoiceId}</strong> đã được gửi tới <strong>{sentTo}</strong>.</p>
            <Button onClick={() => { onSent(); onClose() }}>Đóng</Button>
          </div>
        )}
      </section>
    </div>
  )
}
