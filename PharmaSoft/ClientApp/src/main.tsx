import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './components/pharmasoft/App'
import { installDialogEscape } from './lib/dialogEscape'
import './index.css'

// Phím ESC đóng hộp thoại đang mở trên cùng
installDialogEscape()

// Dữ liệu được tải sau khi đăng nhập (App gọi loadAll với token của người dùng)
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
