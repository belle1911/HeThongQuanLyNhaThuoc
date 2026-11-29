import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * Chặn lỗi hiển thị bất ngờ trong một phân hệ: hiện thông báo và nút thử lại thay vì làm trắng toàn bộ trang.
 * resetKey đổi (vd: chuyển sang menu khác) thì tự thử hiển thị lại.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) { return { error } }

  componentDidCatch(error: Error, info: ErrorInfo) { console.error('[PHARMASOFT] Lỗi hiển thị:', error, info.componentStack) }

  componentDidUpdate(prev: { resetKey?: string }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render() {
    if (!this.state.error) return this.props.children
    return <div className="error-boundary card" role="alert">
      <strong>Phân hệ này gặp lỗi hiển thị</strong>
      <p>Dữ liệu của bạn vẫn được lưu trên máy chủ. Bấm "Thử lại" hoặc chọn chức năng khác trong menu.</p>
      <small>{this.state.error.message}</small>
      <div><button className="button button--primary" onClick={() => this.setState({ error: null })}>Thử lại</button><button className="button button--secondary" onClick={() => window.location.reload()}>Tải lại trang</button></div>
    </div>
  }
}
