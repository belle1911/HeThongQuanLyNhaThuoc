/** Người gửi tin trong chat dược sĩ: 'customer' = khách hàng, 'doctor' = dược sĩ trả lời. */
export type ChatParty = 'customer' | 'doctor'

/** Tin của chính người đang xem nằm bên phải ('mine'), tin của người kia bên trái ('theirs'). */
export function chatSide(sender: ChatParty, viewer: ChatParty): 'mine' | 'theirs' {
  return sender === viewer ? 'mine' : 'theirs'
}
