import { FormEvent, useEffect, useState } from 'react'
import { Icon } from './App'
import type { SessionUser } from './roles'
import { api, errorMessage } from '@/lib/api'

/**
 * Đăng nhập / đăng ký / quên mật khẩu — mọi bước đều gọi API backend (/api/auth/*).
 * Mật khẩu được kiểm tra và băm trên server, OTP do server tạo (bản demo chưa có SMTP sẽ hiển thị mã ngay trên màn hình).
 */

type View = 'login' | 'register' | 'signupOtp' | 'forgot' | 'recoveryOtp' | 'reset' | 'success'
type Challenge = { challengeId: string; sentTo: string; expiresIn: number; resendIn: number; maxAttempts: number; delivery: 'email' | 'demo'; devOtp?: string | null }
type DemoAccount = { id: string; username: string; password: string; role: string; roleLabel: string; initials: string }
export type LoginResult = { token: string; user: SessionUser }

const REMEMBERED_KEY = 'pharmasoft-remembered-user'
const EMAIL_RULE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RULE = /^(0|\+84)[0-9]{9,10}$/
const USERNAME_RULE = /^[a-zA-Z0-9._-]{4,30}$/

/** Đánh giá độ mạnh mật khẩu: 0–4 */
function passwordScore(password: string) {
  let score = 0
  if (password.length >= 8) score++
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++
  if (/\d/.test(password)) score++
  if (/[^A-Za-z0-9]/.test(password) || password.length >= 12) score++
  return score
}
function validatePassword(password: string) {
  if (password.length < 8) return 'Mật khẩu phải có ít nhất 8 ký tự.'
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Mật khẩu cần có cả chữ và số.'
  return ''
}

export function AuthScreen({ onAuthenticated }: { onAuthenticated: (result: LoginResult, remember: boolean) => void }) {
  const [view, setView] = useState<View>('login')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [identifier, setIdentifier] = useState(() => localStorage.getItem(REMEMBERED_KEY) || '')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(() => Boolean(localStorage.getItem(REMEMBERED_KEY)))
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [otp, setOtp] = useState('')
  const [attemptsLeft, setAttemptsLeft] = useState(5)
  const [expiresAt, setExpiresAt] = useState(0)
  const [resendAt, setResendAt] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [resetToken, setResetToken] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([])
  const [selectedDemo, setSelectedDemo] = useState('')

  useEffect(() => { api<DemoAccount[]>('/auth/demo-accounts').then(setDemoAccounts).catch(() => setDemoAccounts([])) }, [])
  useEffect(() => {
    if (!expiresAt) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [expiresAt])

  const secondsLeft = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const resendLeft = Math.max(0, Math.ceil((resendAt - now) / 1000))

  function go(next: View) { setError(''); setNotice(''); setOtp(''); setShowPassword(false); setView(next) }
  function startChallenge(c: Challenge, message: string) {
    setChallenge(c); setOtp(''); setAttemptsLeft(c.maxAttempts)
    setExpiresAt(Date.now() + c.expiresIn * 1000); setResendAt(Date.now() + c.resendIn * 1000); setNow(Date.now())
    setNotice(message)
  }
  async function run(task: () => Promise<void>) {
    setLoading(true); setError('')
    try { await task() } catch (reason) { setError(errorMessage(reason)) } finally { setLoading(false) }
  }

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const id = identifier.trim()
    if (!id || !password) return setError('Vui lòng nhập email hoặc username và mật khẩu.')
    if (id.includes('@') && !EMAIL_RULE.test(id)) return setError('Email đăng nhập không đúng định dạng.')
    void run(async () => {
      const result = await api<LoginResult>('/auth/login', { body: { identifier: id, password, remember } })
      if (remember) localStorage.setItem(REMEMBERED_KEY, id); else localStorage.removeItem(REMEMBERED_KEY)
      onAuthenticated(result, remember)
    })
  }

  function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const value = (key: string) => String(data.get(key) || '').trim()
    const body = { name: value('name'), email: value('email').toLowerCase(), phone: value('phone').replace(/\s/g, ''), username: value('username'), password: String(data.get('password') || '') }
    if (!body.name || !body.email || !body.phone || !body.username || !body.password) return setError('Vui lòng nhập đầy đủ các trường bắt buộc.')
    if (!EMAIL_RULE.test(body.email)) return setError('Email không đúng định dạng.')
    if (!PHONE_RULE.test(body.phone)) return setError('Số điện thoại không đúng định dạng Việt Nam.')
    if (!USERNAME_RULE.test(body.username)) return setError('Username cần 4–30 ký tự, chỉ gồm chữ, số, dấu chấm, gạch dưới hoặc gạch ngang.')
    const passwordError = validatePassword(body.password)
    if (passwordError) return setError(passwordError)
    if (body.password !== String(data.get('confirmation') || '')) return setError('Mật khẩu xác nhận không khớp.')
    if (data.get('terms') !== 'on') return setError('Bạn cần đồng ý với điều khoản sử dụng.')
    void run(async () => {
      const c = await api<Challenge>('/auth/register', { body })
      startChallenge(c, c.delivery === 'email' ? `Mã OTP đã được gửi tới ${c.sentTo}.` : 'Mã OTP đăng ký đã được tạo.')
      setIdentifier(body.username)
      setView('signupOtp')
    })
  }

  function beginRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const id = String(new FormData(event.currentTarget).get('identifier') || '').trim()
    if (!id) return setError('Vui lòng nhập email hoặc username.')
    void run(async () => {
      const c = await api<Challenge>('/auth/forgot', { body: { identifier: id } })
      startChallenge(c, c.delivery === 'email' ? `Mã OTP đã được gửi tới ${c.sentTo}.` : 'Mã OTP khôi phục đã được tạo.')
      setView('recoveryOtp')
    })
  }

  function verifyOtp(purpose: 'signup' | 'recovery') {
    if (!/^\d{6}$/.test(otp)) return setError('Vui lòng nhập mã OTP gồm đúng 6 chữ số.')
    if (secondsLeft <= 0) return setError('Mã OTP đã hết hạn. Vui lòng gửi lại mã mới.')
    void run(async () => {
      try {
        if (purpose === 'signup') {
          await api('/auth/register/verify', { body: { challengeId: challenge?.challengeId, code: otp } })
          setPassword(''); setNotice('Đăng ký và xác minh tài khoản thành công. Bạn có thể đăng nhập ngay.'); setView('success')
        } else {
          const res = await api<{ resetToken: string }>('/auth/forgot/verify', { body: { challengeId: challenge?.challengeId, code: otp } })
          setResetToken(res.resetToken); setNewPassword(''); setNotice(''); setView('reset')
        }
      } catch (reason: any) {
        if (typeof reason?.data?.attemptsRemaining === 'number') setAttemptsLeft(reason.data.attemptsRemaining)
        throw reason
      }
    })
  }

  function resend() {
    if (!challenge || resendLeft > 0) return
    void run(async () => {
      const c = await api<Challenge>('/auth/otp/resend', { body: { challengeId: challenge.challengeId } })
      startChallenge(c, c.delivery === 'email' ? `Đã gửi lại mã OTP tới ${c.sentTo}.` : 'Đã tạo mã OTP mới.')
    })
  }

  function resetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const confirmation = String(new FormData(event.currentTarget).get('confirmation') || '')
    const passwordError = validatePassword(newPassword)
    if (passwordError) return setError(passwordError)
    if (newPassword !== confirmation) return setError('Mật khẩu xác nhận không khớp.')
    void run(async () => {
      const res = await api<{ message: string }>('/auth/reset', { body: { resetToken, password: newPassword } })
      setPassword(''); setNotice(res.message); setView('success')
    })
  }

  return <div className="demo-auth-shell">
    <section className="demo-auth-visual">
      <div className="auth-brand"><div className="brand__mark" /><div><strong>PHARMASOFT</strong><span>Quản lý nhà thuốc thông minh</span></div></div>
      <div className="demo-auth-visual__content"><span><Icon name="shield" size={16} /> PHARMACY OPERATIONS PLATFORM</span><strong>Vận hành nhà thuốc<br />chính xác mỗi ngày.</strong><p>Một không gian thống nhất cho bán hàng, tồn kho, dược sĩ và chăm sóc khách hàng.</p><div><div><Icon name="activity" /><span><strong>20+ phân hệ</strong><small>Đầy đủ quy trình vận hành</small></span></div><div><Icon name="users" /><span><strong>7 vai trò</strong><small>Phân quyền kiểm tra trên server</small></span></div></div></div>
      <div className="demo-auth-disclaimer"><Icon name="shield" /><span><strong>Bảo mật</strong> Mật khẩu được mã hóa trên máy chủ, phiên đăng nhập dùng token và tự hết hạn.</span></div>
    </section>
    <section className="demo-auth-panel"><div className={`demo-auth-card ${view === 'register' ? 'wide' : ''}`}>
      <div className="demo-auth-mobile-brand"><div className="brand__mark" /><strong>PHARMASOFT</strong></div>

      {view === 'login' && <>
        <AuthHeading eyebrow="ĐĂNG NHẬP HỆ THỐNG" title="Chào mừng trở lại" text="Đăng nhập để tiếp tục vào không gian làm việc của bạn." />
        <ErrorMessage text={error} />
        <form className="auth-form" onSubmit={login}>
          <AuthField label="Email hoặc tên đăng nhập" icon="users" name="identifier" autoComplete="username" value={identifier} onChange={v => { setIdentifier(v); setSelectedDemo('') }} />
          <PasswordField label="Mật khẩu" name="password" autoComplete="current-password" value={password} onChange={v => { setPassword(v); setSelectedDemo('') }} show={showPassword} onToggle={() => setShowPassword(!showPassword)} />
          <div className="auth-options"><label className="check-field"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /><span>Ghi nhớ đăng nhập (30 ngày)</span></label><button type="button" onClick={() => go('forgot')}>Quên mật khẩu?</button></div>
          <button className="auth-submit" disabled={loading}>{loading ? <><span className="spinner" />Đang đăng nhập...</> : <>Đăng nhập <Icon name="chevron" /></>}</button>
        </form>
        <div className="auth-register-link">Chưa có tài khoản? <button onClick={() => go('register')}>Đăng ký tài khoản</button></div>
        {demoAccounts.length > 0 && <DemoAccounts accounts={demoAccounts} selectedId={selectedDemo} onSelect={a => { setIdentifier(a.username); setPassword(a.password); setSelectedDemo(a.id); setError('') }} />}
      </>}

      {view === 'register' && <>
        <BackButton onClick={() => go('login')} text="Quay lại đăng nhập" />
        <AuthHeading eyebrow="ĐĂNG KÝ KHÁCH HÀNG" title="Tạo tài khoản mới" text="Tài khoản đăng ký công khai được gán vai trò Khách hàng. Email cần xác minh bằng OTP." />
        <ErrorMessage text={error} />
        <form className="auth-form" onSubmit={register}>
          <div className="demo-register-grid">
            <AuthField label="Họ và tên *" icon="users" name="name" autoComplete="name" />
            <AuthField label="Email *" icon="file" name="email" type="email" autoComplete="email" />
            <AuthField label="Số điện thoại *" icon="customers" name="phone" autoComplete="tel" />
            <AuthField label="Username *" icon="shield" name="username" autoComplete="username" />
            <PasswordField label="Mật khẩu *" name="password" autoComplete="new-password" value={newPassword} onChange={setNewPassword} show={showPassword} onToggle={() => setShowPassword(!showPassword)} />
            <AuthField label="Xác nhận mật khẩu *" icon="check" name="confirmation" type={showPassword ? 'text' : 'password'} autoComplete="new-password" />
          </div>
          <PasswordStrength password={newPassword} />
          <label className="check-field demo-terms"><input name="terms" type="checkbox" /><span>Tôi đồng ý với Điều khoản sử dụng và Chính sách bảo mật.</span></label>
          <button className="auth-submit" disabled={loading}>{loading ? <><span className="spinner" />Đang gửi mã...</> : 'Đăng ký & nhận mã OTP'}</button>
        </form>
      </>}

      {(view === 'signupOtp' || view === 'recoveryOtp') && challenge && <OtpScreen
        challenge={challenge} seconds={secondsLeft} resendIn={resendLeft} attempts={attemptsLeft} otp={otp} setOtp={setOtp}
        error={error} notice={notice} loading={loading}
        onBack={() => go(view === 'signupOtp' ? 'register' : 'forgot')}
        onVerify={() => verifyOtp(view === 'signupOtp' ? 'signup' : 'recovery')} onResend={resend} />}

      {view === 'forgot' && <>
        <BackButton onClick={() => go('login')} text="Quay lại đăng nhập" />
        <div className="auth-step-icon"><Icon name="help" /></div>
        <AuthHeading eyebrow="KHÔI PHỤC TÀI KHOẢN" title="Quên mật khẩu?" text="Nhập email hoặc username để nhận mã OTP đặt lại mật khẩu." centered />
        <ErrorMessage text={error} />
        <form className="auth-form" onSubmit={beginRecovery}><AuthField label="Email hoặc username" icon="users" name="identifier" defaultValue={identifier} /><button className="auth-submit" disabled={loading}>{loading ? <><span className="spinner" />Đang gửi...</> : 'Gửi mã OTP'}</button></form>
      </>}

      {view === 'reset' && <>
        <div className="auth-step-icon"><Icon name="shield" /></div>
        <AuthHeading eyebrow="MẬT KHẨU MỚI" title="Đặt lại mật khẩu" text="Mật khẩu mới cần ít nhất 8 ký tự, có cả chữ và số. Các thiết bị đang đăng nhập sẽ bị đăng xuất." centered />
        <ErrorMessage text={error} />
        <form className="auth-form" onSubmit={resetPassword}>
          <PasswordField label="Mật khẩu mới" name="password" autoComplete="new-password" value={newPassword} onChange={setNewPassword} show={showPassword} onToggle={() => setShowPassword(!showPassword)} />
          <PasswordStrength password={newPassword} />
          <AuthField label="Xác nhận mật khẩu" icon="check" name="confirmation" type={showPassword ? 'text' : 'password'} autoComplete="new-password" />
          <button className="auth-submit" disabled={loading}>{loading ? <><span className="spinner" />Đang lưu...</> : 'Lưu mật khẩu mới'}</button>
        </form>
      </>}

      {view === 'success' && <div className="auth-success"><span><Icon name="check" size={30} /></span><strong>Hoàn tất</strong><p>{notice}</p><button className="auth-submit" onClick={() => go('login')}>Trở về đăng nhập</button></div>}
    </div><div className="auth-footer">© {new Date().getFullYear()} PHARMASOFT <span>•</span> Nhóm 8 <span>•</span> Kết nối bảo mật</div></section>
  </div>
}

function AuthHeading({ eyebrow, title, text, centered = false }: { eyebrow: string; title: string; text: string; centered?: boolean }) {
  return <div className={`auth-heading ${centered ? 'centered' : ''}`}><span>{eyebrow}</span><strong className="demo-auth-title">{title}</strong><p>{text}</p></div>
}
function ErrorMessage({ text }: { text: string }) {
  return text ? <div className="auth-alert" role="alert"><Icon name="help" /><div><strong>Không thể hoàn tất</strong><span>{text}</span></div></div> : null
}
function BackButton({ onClick, text }: { onClick: () => void; text: string }) { return <button className="auth-back" onClick={onClick}>‹ {text}</button> }

function AuthField({ label, icon, name, type = 'text', autoComplete, defaultValue, value, onChange }: { label: string; icon: 'users' | 'file' | 'customers' | 'shield' | 'check'; name: string; type?: string; autoComplete?: string; defaultValue?: string; value?: string; onChange?: (value: string) => void }) {
  return <label className="field"><span>{label}</span><div className="auth-input"><Icon name={icon} /><input name={name} type={type} autoComplete={autoComplete} value={value} defaultValue={value === undefined ? defaultValue : undefined} onChange={onChange ? e => onChange(e.target.value) : undefined} /></div></label>
}
function PasswordField({ label, name, autoComplete, value, onChange, show, onToggle }: { label: string; name: string; autoComplete: string; value: string; onChange: (v: string) => void; show: boolean; onToggle: () => void }) {
  return <label className="field"><span>{label}</span><div className="auth-input"><Icon name="shield" /><input name={name} type={show ? 'text' : 'password'} autoComplete={autoComplete} value={value} onChange={e => onChange(e.target.value)} /><button type="button" onClick={onToggle}>{show ? 'Ẩn' : 'Hiện'}</button></div></label>
}
function PasswordStrength({ password }: { password: string }) {
  if (!password) return null
  const score = passwordScore(password)
  const labels = ['Rất yếu', 'Yếu', 'Trung bình', 'Mạnh', 'Rất mạnh']
  const colors = ['#dc2626', '#ea580c', '#d97706', '#16834a', '#0f6b3a']
  return <div className="password-strength" aria-live="polite"><div>{[0, 1, 2, 3].map(i => <i key={i} style={{ background: i < score ? colors[score] : undefined }} />)}</div><small style={{ color: colors[score] }}>Độ mạnh: {labels[score]}</small></div>
}

function OtpScreen({ challenge, seconds, resendIn, attempts, otp, setOtp, error, notice, loading, onBack, onVerify, onResend }: { challenge: Challenge; seconds: number; resendIn: number; attempts: number; otp: string; setOtp: (v: string) => void; error: string; notice: string; loading: boolean; onBack: () => void; onVerify: () => void; onResend: () => void }) {
  return <>
    <BackButton onClick={onBack} text="Quay lại" />
    <div className="auth-step-icon"><Icon name="shield" /></div>
    <AuthHeading eyebrow="XÁC MINH OTP" title="Nhập mã xác minh" text={`Mã gồm 6 chữ số cho tài khoản ${challenge.sentTo}.`} centered />
    {challenge.devOtp
      ? <div className="demo-otp-code"><span>CHẾ ĐỘ DEMO — CHƯA CẤU HÌNH EMAIL</span><strong>{challenge.devOtp}</strong><small>Mã hết hạn sau {seconds}s • Còn {attempts}/{challenge.maxAttempts} lần thử</small></div>
      : <div className="demo-otp-code"><span>ĐÃ GỬI QUA EMAIL</span><small>Mã hết hạn sau {seconds}s • Còn {attempts}/{challenge.maxAttempts} lần thử</small></div>}
    {notice && <div className="auth-success-note"><Icon name="check" />{notice}</div>}
    <ErrorMessage text={error} />
    <form className="auth-form" onSubmit={e => { e.preventDefault(); onVerify() }}>
      <label className="field"><span>Mã OTP gồm 6 chữ số</span><input className="demo-otp-input" value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus /></label>
      <button className="auth-submit" disabled={loading || attempts <= 0}>{loading ? <><span className="spinner" />Đang xác minh...</> : 'Xác minh mã OTP'}</button>
      <div className="resend">Không nhận được mã? <button type="button" disabled={resendIn > 0 || loading} onClick={onResend}>{resendIn > 0 ? `Gửi lại sau ${resendIn}s` : 'Gửi lại mã'}</button></div>
    </form>
  </>
}

function DemoAccounts({ accounts, selectedId, onSelect }: { accounts: DemoAccount[]; selectedId: string; onSelect: (account: DemoAccount) => void }) {
  return <section className="demo-account-help" aria-label="Tài khoản mẫu"><div className="demo-account-help__heading"><span><Icon name="users" size={14} /></span><div><strong>Tài khoản mẫu</strong><small>Chọn tài khoản để tự điền thông tin đăng nhập</small></div></div><div className="demo-account-help__list">{accounts.map(user => <button key={user.id} type="button" className={selectedId === user.id ? 'selected' : ''} aria-pressed={selectedId === user.id} onClick={() => onSelect(user)}><span className={`demo-account-help__avatar demo-account-help__avatar--${user.role}`}>{user.initials}</span><span className="demo-account-help__details"><strong>{user.roleLabel}</strong><span>{user.username}</span><small>Mật khẩu: {user.password}</small></span><span className="demo-account-help__check">{selectedId === user.id && <Icon name="check" size={14} />}</span></button>)}</div><small className="demo-account-help__note">Danh sách lấy từ server; tài khoản đã đổi mật khẩu sẽ tự ẩn.</small></section>
}
