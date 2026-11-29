/**
 * Phím ESC đóng hộp thoại đang nằm trên cùng (.dialog-layer cuối cùng trong trang).
 * Không cần sửa từng hộp thoại: tìm đúng nút đóng sẵn có của hộp thoại rồi bấm hộ, nên mọi xử lý khi đóng (xóa dữ liệu nháp, dừng camera...) vẫn chạy như khi người dùng tự bấm.
 * Thứ tự tìm: nút có data-dialog-close → nút X (biểu tượng close) ở đầu hộp thoại → nút phụ "Hủy bỏ / Quay lại / Đóng" của hộp xác nhận → bấm ra nền (với hộp thoại đóng khi bấm nền).
 */
const CLOSE_TEXT = /^(đóng|hủy|hủy bỏ|quay lại|để sau|bỏ qua|không)$/i

/** Nút chính / nút nguy hiểm (xác nhận, xóa, hủy đơn...) không bao giờ được ESC bấm hộ. */
const isSafe = (b: HTMLButtonElement) => !b.disabled && !b.matches('.danger-button, .button--primary, [type="submit"]')

/** Trả về nút cần bấm; 'busy' khi nút đóng đang bị khóa (đang xử lý, vd: đang thanh toán) thì ESC không làm gì. */
function findCloseButton(layer: HTMLElement): HTMLElement | 'busy' | null {
  const explicit = layer.querySelector<HTMLElement>('[data-dialog-close]')
  if (explicit) return explicit
  // Nút X: chỉ nhận nút biểu tượng (icon-button), ưu tiên ở phần đầu hộp thoại (tránh nhầm nút X xóa một dòng trong biểu mẫu)
  const isX = (b: HTMLButtonElement) => isSafe(b) && b.matches('.icon-button') && !!b.querySelector('svg[data-icon="close"]')
  const xButton = [...layer.querySelectorAll<HTMLButtonElement>('.dialog__header button')].find(isX) || [...layer.querySelectorAll<HTMLButtonElement>('button')].find(isX)
  if (xButton) return xButton
  if ([...layer.querySelectorAll<HTMLButtonElement>('.icon-button:disabled')].some(b => b.querySelector('svg[data-icon="close"]'))) return 'busy'
  return [...layer.querySelectorAll<HTMLButtonElement>('button')].find(b => isSafe(b) && CLOSE_TEXT.test((b.textContent || '').trim())) || null
}

function topLayer(): HTMLElement | null {
  const layers = [...document.querySelectorAll<HTMLElement>('.dialog-layer')].filter(l => l.offsetParent !== null || getComputedStyle(l).position === 'fixed')
  return layers.length ? layers[layers.length - 1] : null
}

let installed = false

export function installDialogEscape() {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
    const layer = topLayer()
    if (!layer) return
    const button = findCloseButton(layer)
    if (button === 'busy') return
    if (button) { event.preventDefault(); button.click(); return }
    // Hộp thoại chỉ đóng khi bấm ra nền: giả lập thao tác bấm nền
    event.preventDefault()
    layer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    layer.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}
