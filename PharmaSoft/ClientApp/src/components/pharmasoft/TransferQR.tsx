import { useEffect, useRef, useState } from 'react'
import { BrowserQRCodeSvgWriter } from '@zxing/browser'
import { api, errorMessage } from '@/lib/api'
import { Button, Icon } from './App'
import { reload } from '@/lib/persist'

/** Thông tin chuyển khoản do server trả về (GET /api/payment/transfer). payload = chuỗi VietQR chuẩn EMVCo. */
export type TransferInfo = {
  configured: boolean; message?: string
  bankId?: string; bankName?: string; accountNo?: string; accountName?: string
  amount?: number; content?: string; paymentStatus?: string | null; payload?: string
  /** Có webhook ngân hàng: hệ thống tự xác nhận khi tiền về */
  autoConfirm?: boolean
}

const money = (v: number) => `${Math.round(v).toLocaleString('vi-VN')} VNĐ`

/** Lấy thông tin chuyển khoản: theo đơn online (orderId) hoặc theo số tiền + mã tham chiếu tại quầy. */
export function fetchTransfer(params: { orderId?: string; amount?: number; content?: string }): Promise<TransferInfo> {
  const q = new URLSearchParams()
  if (params.orderId) q.set('orderId', params.orderId)
  if (params.amount) q.set('amount', String(Math.round(params.amount)))
  if (params.content) q.set('content', params.content)
  return api<TransferInfo>(`/payment/transfer?${q.toString()}`)
}

/** Mã tham chiếu cho thanh toán tại quầy, in trên mã QR để đối chiếu với sao kê ngân hàng. */
export function newPosReference() {
  const d = new Date(), p = (n: number) => String(n).padStart(2, '0')
  return `PS${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** Vẽ mã QR (SVG) ngay trên trình duyệt từ chuỗi VietQR, không gửi dữ liệu ra dịch vụ ngoài. */
function QrSvg({ payload, size = 210 }: { payload: string; size?: number }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.innerHTML = ''
    try { el.appendChild(new BrowserQRCodeSvgWriter().write(payload, size, size)) } catch { el.textContent = 'Không tạo được mã QR' }
  }, [payload, size])
  return <div ref={box} className="transfer-qr__code" style={{ width: size, height: size }} aria-label="Mã QR chuyển khoản" role="img" />
}

function CopyRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const [copied, setCopied] = useState(false)
  function copy() { void navigator.clipboard?.writeText(value).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500) }) }
  return <div className="transfer-qr__row"><span>{label}</span>{strong ? <strong>{value}</strong> : <b>{value}</b>}<button type="button" onClick={copy} title={`Sao chép ${label.toLowerCase()}`}>{copied ? 'Đã chép' : 'Chép'}</button></div>
}

/**
 * Khung chuyển khoản: mã VietQR thật (app ngân hàng quét được, tự điền số tài khoản, số tiền, nội dung) + thông tin để chuyển tay.
 * Dùng cho khách hàng (đơn online) và dược sĩ (thu tiền tại quầy).
 */
export function TransferQR({ orderId, amount, content, note }: { orderId?: string; amount?: number; content?: string; note?: string }) {
  const [info, setInfo] = useState<TransferInfo | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setInfo(null); setError('')
    fetchTransfer({ orderId, amount, content }).then(r => { if (live) setInfo(r) }).catch(reason => { if (live) setError(errorMessage(reason, 'Không tải được thông tin chuyển khoản.')) })
    return () => { live = false }
  }, [orderId, amount, content])
  if (error) return <div className="transfer-qr transfer-qr--empty"><Icon name="help" /><span>{error}</span></div>
  if (!info) return <div className="transfer-qr transfer-qr--empty"><span>Đang tạo mã thanh toán...</span></div>
  if (!info.configured) return <div className="transfer-qr transfer-qr--empty"><Icon name="help" /><span>{info.message}</span></div>
  return <div className="transfer-qr">
    <div className="transfer-qr__left"><QrSvg payload={info.payload!} /><small>Quét bằng app ngân hàng bất kỳ</small></div>
    <div className="transfer-qr__info">
      <div className="transfer-qr__bank"><small>NGÂN HÀNG</small><strong>{info.bankName}</strong></div>
      <CopyRow label="Số tài khoản" value={info.accountNo!} strong />
      {info.accountName && <div className="transfer-qr__row"><span>Chủ tài khoản</span><b>{info.accountName}</b></div>}
      <CopyRow label="Số tiền" value={money(info.amount || 0)} strong />
      <CopyRow label="Nội dung" value={info.content || ''} strong />
      <p>{note || 'Vui lòng giữ nguyên nội dung chuyển khoản để nhà thuốc đối chiếu.'}</p>
    </div>
  </div>
}

/**
 * Popup thanh toán ngay sau khi khách đặt đơn chuyển khoản: hiện mã QR, cứ 3 giây hỏi server trạng thái thanh toán.
 * Tiền về (webhook ngân hàng tự xác nhận, hoặc nhà thuốc xác nhận tay) → chuyển sang màn hình thanh toán thành công.
 */
export function OrderPaymentPopup({ orderId, total, onClose }: { orderId: string; total: number; onClose: (paid: boolean) => void }) {
  const [paid, setPaid] = useState(false)
  const [auto, setAuto] = useState<boolean | null>(null)
  useEffect(() => {
    if (paid) return
    let live = true
    const check = async () => {
      try {
        const info = await fetchTransfer({ orderId })
        if (!live) return
        setAuto(!!info.autoConfirm)
        if (info.paymentStatus === 'Đã thanh toán') { setPaid(true); void reload('orders', 'notices') }
      } catch { /* thử lại lần sau */ }
    }
    void check()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void check() }, 3000)
    return () => { live = false; window.clearInterval(timer) }
  }, [orderId, paid])
  return <div className="dialog-layer"><section className="dialog payment-popup" role="dialog" aria-modal="true" aria-label="Thanh toán chuyển khoản">
    <div className="dialog__header"><div><div className="eyebrow">{paid ? 'THANH TOÁN THÀNH CÔNG' : 'THANH TOÁN ĐƠN HÀNG'}</div><h2>{paid ? 'Đã nhận được tiền' : `Quét mã để thanh toán ${money(total)}`}</h2><p>Đơn hàng {orderId}</p></div></div>
    {paid
      ? <div className="payment-popup__done"><span><Icon name="check" size={34} /></span><strong>Thanh toán thành công</strong><p>Nhà thuốc đã nhận {money(total)} cho đơn {orderId}. Đơn hàng sẽ sớm được chuẩn bị và giao đến bạn.</p></div>
      : <><TransferQR orderId={orderId} note="Giữ nguyên nội dung chuyển khoản (mã đơn) để hệ thống nhận diện." />
        <div className="payment-popup__waiting"><i className="payment-popup__spinner" aria-hidden="true" /><span>{auto === false ? 'Đang chờ nhà thuốc xác nhận đã nhận tiền...' : 'Đang chờ ngân hàng báo tiền về, màn hình sẽ tự chuyển khi thanh toán thành công...'}</span></div></>}
    <div className="dialog__footer payment-popup__footer">{paid
      ? <Button icon="invoice" onClick={() => onClose(true)}>Xem đơn hàng</Button>
      : <Button variant="secondary" onClick={() => onClose(false)}>Tôi sẽ thanh toán sau</Button>}</div>
  </section></div>
}
