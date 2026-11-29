import { readCollection, reload, useCollection, usePersistentState } from '@/lib/persist'
import { api, errorMessage } from '@/lib/api'
import { todayVN } from '@/lib/today'
import { chatSide, type ChatParty } from '@/lib/chat'
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Icon } from './App'
import { ProductImage } from './ProductImage'

type ChatMessage={id:number;sender:'user'|'bot';text:string;time:string;products?:Medicine[];error?:boolean;doctorReferral?:boolean}
type Medicine={id:string;name:string;category:string;price:string;stock:number;unit:string;expiry:string;ingredient:string;color:string;prescription?:boolean;usage?:string;precautions?:string}
type LiveProduct={id:string;name:string;category:string;price:number;stock:number;unit:string;expiry:string;prescription?:boolean;listed?:boolean;discontinued?:boolean}
/**
 * Dữ liệu tra cứu của chatbot: hướng dẫn dùng thuốc lấy từ collection "chatbot-medicines",
 * còn tên, giá, tồn kho, hạn dùng, kê đơn luôn lấy từ danh sách thuốc thật ("products") để không bị lệch.
 * Thuốc đã ngừng bán (hoặc khách hàng không được thấy) thì không gợi ý.
 */
const chatMedicines=():Medicine[]=>{
  const live=readCollection<LiveProduct[]>('products',[])
  return readCollection<Medicine[]>('chatbot-medicines',[]).flatMap(m=>{
    const p=live.find(x=>x.id===m.id)
    if(!p||p.discontinued)return []
    return [{...m,name:p.name,category:p.category,price:`${Number(p.price||0).toLocaleString('vi-VN')} VNĐ`,stock:p.stock,unit:p.unit,expiry:p.expiry,prescription:!!p.prescription}]
  })
}
const suggestions=['Thuốc giảm đau hạ sốt','Cách dùng Panadol Extra','Triệu chứng cảm cúm','Thuốc dạ dày Omeprazol','Kháng sinh Augmentin','Lưu ý khi dùng Paracetamol']
const now=()=>new Date().toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'})

type HistorySession={id:number;title:string;preview:string;date:string;messages:ChatMessage[]}

export function MedicineChatbot({onNavigate}:{onNavigate?:(view:string)=>void}){
  const welcome:ChatMessage={id:1,sender:'bot',text:'Xin chào! Tôi là Trợ lý Dược sĩ AI PHARMASOFT.\n\nTôi có thể hỗ trợ bạn:\n• Tra cứu thông tin thuốc, giá bán, tồn kho và hạn sử dụng.\n• Hướng dẫn cách dùng và các lưu ý an toàn khi sử dụng thuốc.\n• Tư vấn cách xử trí ban đầu cho các triệu chứng thông thường (đau đầu, sốt, cảm cúm, đau dạ dày, tiêu chảy...).\n\n⚠️ Lưu ý an toàn: Trợ lý không tự ý chẩn đoán hoặc kê đơn thuốc đặc trị. Nếu có triệu chứng nghiêm trọng hoặc cần dùng thuốc kê đơn, vui lòng liên hệ Bác sĩ chuyên môn!',time:now()}
  const [open,setOpen]=useState(true)
  const [messages,setMessages]=useState<ChatMessage[]>([welcome])
  const [input,setInput]=useState('')
  const [loading,setLoading]=useState(false)
  const [selected,setSelected]=useState<Medicine|null>(null)
  const [activeSessionId,setActiveSessionId]=useState(1)
  const [history,setHistory]=useState<HistorySession[]>([
    {id:1,title:'Tư vấn thuốc giảm đau, sốt',preview:'Panadol Extra, Efferalgan 500mg...',date:'Hôm nay',messages:[welcome]},
    {id:2,title:'Cách dùng Oresol và Smecta',preview:'Pha đúng 200ml nước, bù điện giải...',date:'Hôm qua',messages:[
      {id:1,sender:'user',text:'Bị tiêu chảy nên uống thuốc gì và pha Oresol thế nào?',time:'10:15'},
      {id:2,sender:'bot',text:'💧 TƯ VẤN TIÊU CHẢY & BÙ NƯỚC ĐIỆN GIẢI:\n\n• Ưu tiên số 1: Bù nước bằng Oresol 245. BẮT BUỘC pha đúng 1 gói vào 200ml nước sôi để nguội, uống từng ngụm nhỏ sau mỗi lần đi ngoài.\n• Giảm tiêu chảy: Dùng Smecta 3g (uống cách xa bữa ăn và cách các thuốc khác ít nhất 2 giờ).\n• Lưu ý: Nếu đi ngoài phân có máu, mất nước mắt trũng hoặc sốt cao, cần đến cơ sở y tế ngay.',time:'10:16',products:chatMedicines().filter(m=>m.id==='MED-0004'||m.id==='MED-0011')}
    ]},
    {id:3,title:'Cảnh báo kháng sinh Augmentin',preview:'Thuốc kê đơn, cần đơn bác sĩ...',date:'22/06/2025',messages:[
      {id:1,sender:'user',text:'Tôi bị đau họng có uống được Augmentin không?',time:'16:20'},
      {id:2,sender:'bot',text:'⚠️ CẢNH BÁO AN TOÀN — THUỐC KÊ ĐƠN (Rx):\n\nAugmentin 625mg là KHÁNG SINH KÊ ĐƠN BẮT BUỘC. Đa số đau họng thông thường là do virus, kháng sinh không có tác dụng và có thể gây dị ứng, rối loạn đường ruột hoặc vi khuẩn kháng thuốc.\n\n👨‍⚕️ Khuyến nghị: Bạn hãy súc họng nước muối ấm, uống nhiều nước và đi khám bác sĩ để được chẩn đoán chính xác, hoặc bấm "Chat dược sĩ" để được tư vấn thêm.',time:'16:21',products:chatMedicines().filter(m=>m.id==='MED-0002'),doctorReferral:true}
    ]}
  ])
  const bottom=useRef<HTMLDivElement>(null)
  // Cuộn riêng khung tin nhắn xuống tin mới nhất (không kéo cả trang)
  useEffect(()=>{const box=bottom.current?.closest('.chat-messages');box?.scrollTo({top:box.scrollHeight,behavior:'smooth'})},[messages,loading])

  function reply(question:string):{text:string;products?:Medicine[];error?:boolean;doctorReferral?:boolean}{
    const raw=question.trim(),lower=raw.toLowerCase()

    // 1. Dấu hiệu nguy hiểm / Cấp cứu
    if(lower.includes('khó thở')||lower.includes('tức ngực')||lower.includes('đau thắt ngực')||lower.includes('co giật')||lower.includes('nôn ra máu')||lower.includes('ho ra máu')||lower.includes('sốt co giật')||lower.includes('mất ý thức')||lower.includes('hôn mê')||lower.includes('ngộ độc nặng')||lower.includes('sốc phản vệ')){
      return {text:'🚨 CẢNH BÁO Y TẾ KHẨN CẤP:\n\nTriệu chứng bạn mô tả là dấu hiệu nguy hiểm có thể đe dọa tính mạng.\n\n⛔ Vui lòng KHÔNG tự ý dùng bất kỳ loại thuốc nào tại nhà.\n🚑 Hãy gọi ngay Cấp cứu 115 hoặc đến khoa Cấp cứu của bệnh viện gần nhất để được can thiệp y tế kịp thời!',error:true,doctorReferral:true}
    }

    // 2. Thuốc kê đơn & Kháng sinh (Prescription Guardrails)
    if(lower.includes('augmentin')||lower.includes('kháng sinh')||lower.includes('amoxicillin')||lower.includes('cephalexin')||lower.includes('azithromycin')||lower.includes('ciprofloxacin')||lower.includes('huyết áp')||lower.includes('amlodipine')||lower.includes('tiểu đường')||lower.includes('insulin')||lower.includes('an thần')||lower.includes('thuốc ngủ')||lower.includes('diazepam')||lower.includes('corticoid')||lower.includes('prednisolone')){
      const match=chatMedicines().filter(m=>m.prescription||m.category.includes('Kháng sinh')||lower.includes(m.name.toLowerCase()))
      return {text:'⚠️ CẢNH BÁO AN TOÀN — THUỐC KÊ ĐƠN (Rx):\n\nThuốc bạn đang tra cứu là THUỐC KÊ ĐƠN BẮT BUỘC. Theo quy định của Bộ Y tế và tiêu chuẩn thực hành dược:\n• Chatbot tuyệt đối không tự ý chẩn đoán hoặc hướng dẫn sử dụng kháng sinh/thuốc kê đơn khi chưa có chỉ định của bác sĩ.\n• Tự ý dùng thuốc kê đơn có thể gây kháng kháng sinh, sốc phản vệ hoặc tổn thương chức năng gan/thận.\n\n👨‍⚕️ Hướng dẫn cho bạn:\n1. Tham khảo ý kiến bác sĩ chuyên khoa, hoặc hỏi dược sĩ (bấm "Chat dược sĩ" trên menu để kết nối ngay).\n2. Xuất trình đơn thuốc hợp lệ từ cơ sở y tế khi mua thuốc tại quầy PHARMASOFT.',products:match.length?match:chatMedicines().filter(m=>m.id==='MED-0002'),doctorReferral:true}
    }

    // 3. Triệu chứng đau đầu / sốt
    if(lower.includes('giảm đau')||lower.includes('hạ sốt')||lower.includes('đau đầu')||lower.includes('nhức đầu')||lower.includes('sốt')||lower.includes('đau răng')||lower.includes('đau cơ')||lower.includes('panadol')||lower.includes('efferalgan')){
      const prods=chatMedicines().filter(m=>m.category.includes('Giảm đau'))
      return {text:'💊 TƯ VẤN TRIỆU CHỨNG ĐAU ĐẦU / SỐT THÔNG THƯỜNG:\n\n• Hoạt chất không kê đơn ưu tiên: Paracetamol (Panadol Extra 500mg, Efferalgan 500mg viên sủi).\n• Liều dùng tham khảo: Người lớn 1 viên 500mg (hoặc tối đa 2 viên nếu đau nhiều), cách nhau 4-6 giờ. Tối đa 4g (8 viên 500mg)/ngày.\n\n⚠️ Lưu ý an toàn:\n- Tuyệt đối KHÔNG uống rượu bia khi dùng thuốc (nguy cơ hủy hoại tế bào gan cấp tính).\n- Nghỉ ngơi nơi thoáng khí, chườm ấm trán/nách/bẹn và uống nhiều nước.\n- Nếu sốt cao trên 39°C kéo dài trên 3 ngày không hạ, cần đến bệnh viện khám ngay.',products:prods}
    }

    // 4. Cảm cúm, hắt hơi, sổ mũi
    if(lower.includes('cảm cúm')||lower.includes('sổ mũi')||lower.includes('nghẹt mũi')||lower.includes('chảy nước mũi')||lower.includes('hắt hơi')||lower.includes('cảm lạnh')||lower.includes('decolgen')){
      const prods=chatMedicines().filter(m=>m.id==='MED-0008'||m.id==='MED-0003'||m.id==='MED-0007')
      return {text:'🤧 TƯ VẤN CẢM CÚM, NGHẸT MŨI, SỔ MŨI:\n\n• Thuốc tham khảo: Decolgen Forte (giảm nghẹt mũi, hắt hơi, hạ sốt nhẹ), xịt rửa mũi bằng nước muối sinh lý NaCl 0.9%.\n• Tăng sức đề kháng: Bổ sung Vitamin C DHG 500mg hoặc Berocca sủi giúp cơ thể nhanh hồi phục.\n\n⚠️ Lưu ý an toàn:\n- Thuốc cảm thường có hoạt chất kháng histamin gây buồn ngủ, tránh lái xe hoặc làm việc trên cao.\n- Giữ ấm cổ ngực, uống nhiều nước ấm pha mật ong gừng.\n- Nếu kèm khó thở hoặc sốt cao kéo dài trên 7 ngày, cần đến bệnh viện khám.',products:prods}
    }

    // 5. Đau dạ dày, ợ chua, trào ngược
    if(lower.includes('dạ dày')||lower.includes('đau bao tử')||lower.includes('ợ chua')||lower.includes('ợ nóng')||lower.includes('trào ngược')||lower.includes('omeprazol')){
      const prods=chatMedicines().filter(m=>m.id==='MED-0005')
      return {text:'🫄 TƯ VẤN ĐAU DẠ DÀY / Ợ CHUA / TRÀO NGƯỢC:\n\n• Sản phẩm tham khảo: Omeprazol 20mg (giảm tiết acid dịch vị dạ dày).\n• Cách dùng đúng: Uống 1 viên vào buổi sáng trước bữa ăn 30-60 phút. Nuốt nguyên viên với nước lọc, không nhai hoặc nghiền nát.\n\n⚠️ Lưu ý an toàn & chế độ sinh hoạt:\n- Ăn đúng giờ, không để bụng quá đói hoặc quá no; tránh đồ cay nóng, nhiều dầu mỡ, kiêng rượu bia, cà phê.\n- Không nằm ngay sau khi ăn (chờ tối thiểu 2-3 tiếng).\n- Omeprazol là thuốc cần theo dõi. Nếu đau dữ dội, nôn ra máu hoặc sụt cân nhanh, hãy đến cơ sở y tế nội soi dạ dày ngay.',products:prods}
    }

    // 6. Tiêu chảy, rối loạn tiêu hóa, bù nước
    if(lower.includes('tiêu chảy')||lower.includes('đi ngoài')||lower.includes('ngộ độc')||lower.includes('smecta')||lower.includes('oresol')||lower.includes('rối loạn tiêu hóa')||lower.includes('bù nước')){
      const prods=chatMedicines().filter(m=>m.id==='MED-0004'||m.id==='MED-0011')
      return {text:'💧 TƯ VẤN TIÊU CHẢY & RỐI LOẠN TIÊU HÓA:\n\n• Nguyên tắc quan trọng nhất: BÙ NƯỚC VÀ ĐIỆN GIẢI KỊP THỜI.\n• Sản phẩm tham khảo:\n  1. Oresol 245: BẮT BUỘC pha đúng 1 gói vào 200ml nước sôi để nguội, uống từng ngụm nhỏ rải rác.\n  2. Smecta 3g: Hấp phụ độc tố và bảo vệ niêm mạc ruột. Uống cách xa bữa ăn và cách xa các thuốc khác ít nhất 2 giờ.\n\n⚠️ Cảnh báo an toàn:\n- Nếu đi ngoài nhiều lần kiệt sức, phân có máu hoặc sốt cao, cần đưa người bệnh đến cơ sở y tế ngay.',products:prods}
    }

    // 7. Ho, đau rát họng, viêm họng
    if(lower.includes('đau họng')||lower.includes('rát họng')||lower.includes('viêm họng')||lower.includes('ho')||lower.includes('khản tiếng')){
      const prods=chatMedicines().filter(m=>m.id==='MED-0003'||m.id==='MED-0006')
      return {text:'🫁 TƯ VẤN HO & ĐAU RÁT HỌNG:\n\n• Chăm sóc tại nhà: Súc họng bằng nước muối sinh lý ấm 3-4 lần/ngày, uống nhiều nước ấm, ngậm chanh mật ong hoặc viên ngậm thảo dược.\n• Hỗ trợ: Bổ sung Vitamin C 500mg tăng cường miễn dịch.\n\n⚠️ Lưu ý an toàn:\n- Đa số viêm họng cấp là do virus, KHÔNG tự ý mua kháng sinh uống khi chưa có chỉ định của bác sĩ.\n- Nếu ho khạc đờm đặc màu xanh/vàng kèm sốt cao, hoặc đau rát họng kéo dài trên 1 tuần, hãy đi khám tai mũi họng.',products:prods}
    }

    // 8. Dị ứng, mẩn ngứa, mề đay
    if(lower.includes('dị ứng')||lower.includes('mề đay')||lower.includes('mẩn ngứa')||lower.includes('ngứa da')||lower.includes('phát ban')){
      return {text:'🌿 TƯ VẤN DỊ ỨNG & MẨN NGỨA:\n\n• Xử trí ban đầu: Ngưng tiếp xúc ngay với tác nhân nghi ngờ (thức ăn lạ, mỹ phẩm, thời tiết lạnh, lông thú cưng).\n• Thuốc không kê đơn tham khảo: Thuốc kháng Histamin thế hệ mới (như Cetirizine 10mg hoặc Loratadine 10mg) giúp giảm ngứa, ít gây buồn ngủ.\n\n⚠️ CẢNH BÁO NGUY HIỂM:\n- Nếu xuất hiện phù môi, sưng mí mắt, tức ngực, khó thở, phải đến bệnh viện cấp cứu ngay vì đây là dấu hiệu phản vệ nguy kịch.',doctorReferral:true}
    }

    // 9. Mệt mỏi, suy nhược, bổ sung vitamin
    if(lower.includes('vitamin')||lower.includes('mệt mỏi')||lower.includes('suy nhược')||lower.includes('tăng đề kháng')||lower.includes('uể oải')||lower.includes('berocca')){
      const prods=chatMedicines().filter(m=>m.category.includes('Vitamin'))
      return {text:'✨ TƯ VẤN NÂNG CAO SỨC KHỎE & BỔ SUNG VITAMIN:\n\n• Sản phẩm tham khảo:\n  1. Vitamin C DHG 500mg: Tăng sức đề kháng, chống oxy hóa, hỗ trợ hấp thu sắt.\n  2. Berocca Performance: Tổ hợp Vitamin nhóm B, C, Kẽm, Magie giúp phục hồi thể lực và giảm căng thẳng trí não.\n\n⚠️ Cách sử dụng tối ưu:\n- Uống vào buổi sáng hoặc trưa sau bữa ăn. KHÔNG uống buổi tối muộn (dễ gây mất ngủ, nguy cơ lắng cặn sỏi thận oxalat).\n- Uống kèm tối thiểu 1.5 - 2 lít nước lọc trong ngày.',products:prods}
    }

    // 10. Cách sử dụng / Liều dùng chung hoặc của thuốc đã chọn
    if(lower.includes('cách dùng')||lower.includes('hướng dẫn sử dụng')||lower.includes('uống như thế nào')||lower.includes('trước hay sau ăn')||lower.includes('liều dùng')||lower.includes('uống lúc nào')){
      if(selected&&selected.usage){
        return {text:`📋 HƯỚNG DẪN SỬ DỤNG CHO ${selected.name.toUpperCase()}:\n\n• Chỉ định / Nhóm: ${selected.category}\n• Cách dùng: ${selected.usage}\n• Lưu ý an toàn: ${selected.precautions||'Đọc kỹ tờ hướng dẫn sử dụng trong hộp thuốc.'}`}
      }
      return {text:'📋 NGUYÊN TẮC SỬ DỤNG THUỐC AN TOÀN TỪ DƯỢC SĨ:\n\n1. Đúng thuốc, đúng liều lượng, đúng thời điểm (đọc kỹ hướng dẫn sử dụng đi kèm thuốc).\n2. Thời điểm uống thuốc thông thường:\n   - Trước ăn 30-60 phút: Thuốc bảo vệ dạ dày, giảm tiết acid (Omeprazol).\n   - Sau ăn no: Thuốc giảm đau hạ sốt kháng viêm (Paracetamol, Decolgen), Vitamin.\n3. Uống thuốc với nước lọc đun sôi để nguội. Tránh uống cùng nước ngọt có ga, trà, cà phê hay rượu bia.\n4. Với viên sủi: Luôn hòa tan hoàn toàn trong cốc nước 150-200ml trước khi uống.\n\n💡 Bạn có thể chọn hoặc nhập tên một thuốc cụ thể để tôi hướng dẫn chi tiết hơn!'}
    }

    // 11. Lưu ý / Tác dụng phụ / Kiêng kỵ
    if(lower.includes('lưu ý')||lower.includes('tác dụng phụ')||lower.includes('chống chỉ định')||lower.includes('kiêng')||lower.includes('rượu bia')||lower.includes('bà bầu')||lower.includes('mang thai')||lower.includes('cho con bú')){
      if(selected&&selected.precautions){
        return {text:`⚠️ LƯU Ý AN TOÀN CHO ${selected.name.toUpperCase()}:\n\n${selected.precautions}\n\n• Nếu gặp triệu chứng bất thường như phát ban, ngứa, chóng mặt hoặc nôn ói, hãy ngưng thuốc và liên hệ dược sĩ/bác sĩ ngay.`}
      }
      return {text:'⚠️ CÁC LƯU Ý QUAN TRỌNG KHI SỬ DỤNG THUỐC:\n\n1. RƯỢU BIA: Tuyệt đối không uống rượu bia khi dùng thuốc (đặc biệt Paracetamol, kháng sinh, thuốc cảm).\n2. ĐỐI TƯỢNG ĐẶC BIỆT: Phụ nữ mang thai, mẹ cho con bú, trẻ nhỏ dưới 2 tuổi và người cao tuổi suy gan thận BẮT BUỘC phải có chỉ định của bác sĩ hoặc dược sĩ trước khi dùng thuốc.\n3. DỊ ỨNG: Ngưng sử dụng ngay lập tức nếu có dấu hiệu mẩn đỏ, ngứa, sưng mặt hoặc khó thở.\n4. HẠN DÙNG & BẢO QUẢN: Luôn kiểm tra hạn dùng, bảo quản nơi khô ráo, tránh ánh sáng trực tiếp, xa tầm tay trẻ em.'}
    }

    // 12. Tồn kho / Giá bán / Hạn sử dụng của thuốc cụ thể
    if((lower.includes('còn hàng')||lower.includes('tồn kho'))&&selected){
      return {text:`📦 ${selected.name} hiện còn ${selected.stock} ${selected.unit} trong hệ thống nhà thuốc (Mã: ${selected.id}).`}
    }
    if(lower.includes('giá')&&selected){
      return {text:`🏷️ Giá bán niêm yết của ${selected.name} là ${selected.price} / ${selected.unit}.`}
    }
    if((lower.includes('hạn')||lower.includes('hạn sử dụng'))&&selected){
      return {text:`📅 Lô thuốc ${selected.name} hiện tại có hạn sử dụng đến ngày ${selected.expiry}. Vui lòng đối chiếu trên bao bì khi nhận thuốc.`}
    }

    // 13. Tìm kiếm theo tên thuốc cụ thể
    const matchedProducts=chatMedicines().filter(m=>lower.includes(m.name.toLowerCase())||lower.includes(m.id.toLowerCase())||lower.includes(m.ingredient.toLowerCase().split(',')[0].trim()))
    if(matchedProducts.length>0){
      const p=matchedProducts[0]
      return {
        text:`🔍 THÔNG TIN SẢN PHẨM: ${p.name.toUpperCase()}\n\n• Mã thuốc: ${p.id} • Nhóm: ${p.category}\n• Hoạt chất: ${p.ingredient}\n• Giá niêm yết: ${p.price} • Tồn kho: ${p.stock} ${p.unit}\n• Hạn dùng: ${p.expiry}\n• Phân loại: ${p.prescription?'Thuốc kê đơn (Rx) — Cần đơn bác sĩ':'Thuốc không kê đơn (OTC)'}\n\n${p.usage?`💡 Cách dùng: ${p.usage}\n`:''}${p.precautions?`⚠️ Lưu ý: ${p.precautions}`:''}`,
        products:matchedProducts
      }
    }

    // 14. Trường hợp chưa đủ thông tin / Không tìm thấy dữ liệu phù hợp -> Hướng dẫn liên hệ Bác sĩ / Dược sĩ
    return {
      text:'🤔 CHƯA ĐỦ THÔNG TIN ĐỂ TƯ VẤN AN TOÀN:\n\nHệ thống chưa ghi nhận đủ dữ liệu về độ tuổi, tiền sử bệnh và triệu chứng chi tiết của bạn để đưa ra khuyến nghị phù hợp.\n\n👨‍⚕️ Để đảm bảo an toàn tuyệt đối cho sức khỏe:\n1. Bấm vào mục "Chat dược sĩ" trên menu để được dược sĩ tư vấn trực tuyến.\n2. Gọi Hotline Nhà thuốc PHARMASOFT: 1900 6868 để trao đổi trực tiếp với Dược sĩ chuyên môn.\n3. Hoặc bạn có thể thử đặt câu hỏi cụ thể hơn về tên thuốc (ví dụ: Panadol, Smecta, Vitamin C) hoặc triệu chứng (đau đầu, sốt, đau dạ dày...).',
      error:false,
      doctorReferral:true
    }
  }

  function send(text=input){
    const question=text.trim();if(!question||loading)return
    const userMsg:ChatMessage={id:Date.now(),sender:'user',text:question,time:now()}
    const nextMessages=[...messages,userMsg]
    setMessages(nextMessages)
    setInput('')
    setLoading(true)

    // Cập nhật preview trong lịch sử
    setHistory(prev=>prev.map(item=>item.id===activeSessionId?{...item,preview:question.slice(0,35)+'...',messages:nextMessages}:item))

    window.setTimeout(()=>{
      const response=reply(question)
      const botMsg:ChatMessage={id:Date.now()+1,sender:'bot',text:response.text,time:now(),products:response.products,error:response.error,doctorReferral:response.doctorReferral}
      const finalMessages=[...nextMessages,botMsg]
      setMessages(finalMessages)
      setLoading(false)
      setHistory(prev=>prev.map(item=>item.id===activeSessionId?{...item,preview:response.text.slice(0,40)+'...',messages:finalMessages}:item))
    },600)
  }

  function submit(e:FormEvent){e.preventDefault();send()}

  function clear(){
    const newId=Date.now()
    const newSession:HistorySession={id:newId,title:'Cuộc trò chuyện mới',preview:'Bắt đầu tra cứu',date:'Bây giờ',messages:[welcome]}
    setHistory(prev=>[newSession,...prev])
    setActiveSessionId(newId)
    setMessages([welcome])
    setSelected(null)
  }

  function switchSession(session:HistorySession){
    setActiveSessionId(session.id)
    setMessages(session.messages&&session.messages.length?session.messages:[welcome])
    setSelected(null)
  }

  if(!open)return <div className="chatbot-entry card"><span><Icon name="bot" size={32}/></span><h2>Trợ lý tra cứu thuốc</h2><p>Tìm nhanh thông tin giá, tồn kho, danh mục, cách dùng và lưu ý từ hệ thống PHARMASOFT.</p><Button icon="bot" onClick={()=>setOpen(true)}>Mở chatbot</Button><div className="medical-disclaimer"><Icon name="shield"/><span>Không thay thế tư vấn của bác sĩ hoặc dược sĩ có chuyên môn.</span></div></div>

  return <div className="chatbot-shell card">
    <aside className="chat-history-panel">
      <div className="chat-history-title"><span><Icon name="bot"/></span><div><strong>Trợ lý PHARMASOFT</strong><small><i/> Sẵn sàng tra cứu</small></div></div>
      <Button icon="plus" onClick={clear}>Cuộc trò chuyện mới</Button>
      <div className="history-label">LỊCH SỬ TRÒ CHUYỆN</div>
      <div className="conversation-history">
        {history.map(item=><button key={item.id} className={activeSessionId===item.id?'active':''} onClick={()=>switchSession(item)}><Icon name="file"/><div><strong>{item.title}</strong><span>{item.preview}</span><small>{item.date}</small></div></button>)}
      </div>
      <div className="chat-data-note"><Icon name="help"/><span>Trợ lý AI tuân thủ nguyên tắc an toàn dược phẩm và không thay thế chẩn đoán y khoa.</span></div>
    </aside>

    <section className="chat-main">
      <header className="chat-main-header">
        <div><span className="chatbot-avatar"><Icon name="bot"/></span><div><strong>Trợ lý tra cứu & Tư vấn thuốc AI</strong><small>Thông tin quản lý sản phẩm • Hướng dẫn an toàn</small></div></div>
        <div style={{display:'flex',gap:6}}>
          {onNavigate&&<Button variant="secondary" icon="doctor" onClick={()=>onNavigate('Chat dược sĩ')}>Chat Dược sĩ</Button>}
          <button className="icon-button" title="Xóa cuộc trò chuyện" onClick={clear}><Icon name="archive"/></button>
          <button className="icon-button" title="Thu nhỏ" onClick={()=>setOpen(false)}><Icon name="close"/></button>
        </div>
      </header>

      <div className="medical-warning"><Icon name="shield"/><span><strong>Lưu ý an toàn:</strong> Chatbot không tự ý chẩn đoán hay kê đơn thuốc đặc trị. Hãy tham khảo ý kiến bác sĩ hoặc dược sĩ có chuyên môn trước khi dùng thuốc.</span></div>

      <div className="chat-messages">
        {messages.map(message=><div className={`chat-message ${message.sender} ${message.error?'error':''}`} key={message.id}>
          {message.sender==='bot'&&<span className="message-avatar"><Icon name={message.error?'help':'bot'}/></span>}
          <div className="message-content">
            <div className="message-bubble" style={{whiteSpace:'pre-line'}}>{message.text}</div>
            {message.doctorReferral&&onNavigate&&<div style={{marginTop:8}}>
              <Button icon="doctor" onClick={()=>onNavigate('Chat dược sĩ')}>Kết nối Dược sĩ tư vấn trực tuyến</Button>
            </div>}
            {message.products&&<div className="medicine-chat-results">
              {message.products.map(product=><button className={selected?.id===product.id?'selected':''} key={product.id} onClick={()=>{setSelected(product);setMessages(prev=>[...prev,{id:Date.now(),sender:'bot',text:`Đã chọn ${product.name} (${product.id}).\n• Giá niêm yết: ${product.price}\n• Tồn kho: ${product.stock} ${product.unit}\n• Hạn dùng: ${product.expiry}\n• Phân loại: ${product.prescription?'Thuốc kê đơn (Rx)':'Không kê đơn (OTC)'}\n\nBạn có thể hỏi thêm: "cách dùng thuốc này", "lưu ý tác dụng phụ" hoặc "giá thuốc này bao nhiêu".`,time:now()}])}}>
                <ProductImage className="medicine-product-image" name={product.name} strength={product.category} color={product.color}/>
                <div>
                  <strong>{product.name}</strong>
                  <small>{product.id} • {product.category} {product.prescription?'• Kê đơn':''}</small>
                  <b>{product.price}</b>
                </div>
                <div>
                  <Badge kind={product.stock<10?'warning':'ok'}>{product.stock} {product.unit}</Badge>
                  <small>HSD: {product.expiry}</small>
                </div>
                <Icon name="chevron"/>
              </button>)}
            </div>}
            <time>{message.time}</time>
          </div>
        </div>)}

        {loading&&<div className="chat-message bot"><span className="message-avatar"><Icon name="bot"/></span><div className="message-content"><div className="message-bubble typing"><i/><i/><i/></div><time>Đang phân tích và tra cứu dữ liệu...</time></div></div>}
        <div ref={bottom}/>
      </div>

      <div className="suggested-questions">
        <span>Gợi ý:</span>
        {suggestions.map(s=><button key={s} onClick={()=>send(s)}>{s}</button>)}
      </div>

      <form className="chat-composer" onSubmit={submit}>
        <button type="button" title="Gợi ý câu hỏi" onClick={()=>send('Nguyên tắc sử dụng thuốc an toàn')}><Icon name="grid"/></button>
        <input value={input} onChange={e=>setInput(e.target.value)} placeholder="Nhập tên thuốc, triệu chứng thông thường hoặc câu hỏi..." disabled={loading}/>
        <button className="send-button" disabled={!input.trim()||loading}><Icon name="chevron"/></button>
      </form>
    </section>
  </div>
}

type Doctor={id:number|string;name:string;initials:string;specialty:string;experience:string;status:'Đang trực tuyến'|'Đang bận'|'Ngoại tuyến';next:string;color:string}
/** Tin nhắn chat dược sĩ. Mỗi khách hàng (customerId) có cuộc trò chuyện riêng; sender 'doctor' = dược sĩ trả lời. */
type LiveMessage={id:number;sender:'customer'|'doctor';text:string;time:string;date?:string;customerId?:string;customerName?:string;doctorId?:string;staffName?:string;image?:boolean}
type Conversation={customerId:string;customerName:string;messages:LiveMessage[];waiting:number;last:LiveMessage}

const initialsOf=(name:string)=>name.replace(/^(DS|BS)\.\s*/i,'').split(/\s+/).filter(Boolean).slice(-2).map(w=>w[0]).join('').toUpperCase()||'DS'
/** Số tin khách gửi sau lần trả lời gần nhất của dược sĩ. */
const waitingOf=(messages:LiveMessage[])=>{const lastReply=messages.map(m=>m.sender).lastIndexOf('doctor');return messages.slice(lastReply+1).filter(m=>m.sender==='customer').length}

/** Gửi tin nhắn qua API riêng (server tự gắn khách hàng), rồi tải lại tin nhắn. */
async function sendChat(body:{text:string;customerId?:string;doctorId?:string}){
  await api('/chat/messages',{method:'POST',body})
  await reload('live-chat')
}

/** Tự tải lại tin nhắn mỗi 5 giây khi đang mở màn hình chat. */
function useChatPolling(){
  useEffect(()=>{const timer=window.setInterval(()=>{if(document.visibilityState==='visible')void reload('live-chat')},5000);return()=>window.clearInterval(timer)},[])
}

export function DoctorChat({staff=false,userName='',userInitials=''}:{staff?:boolean;userName?:string;userInitials?:string}){
  useChatPolling()
  const messages=useCollection<LiveMessage[]>('live-chat',[])
  const doctors=useCollection<Doctor[]>('doctors',[])
  return <div className="doctor-module">
    <div className="doctor-simulation-banner"><Icon name="doctor"/><div><strong>{staff?'Tư vấn khách hàng':'Trò chuyện với dược sĩ'}</strong><span>{staff?'Mỗi khách hàng là một cuộc trò chuyện riêng. Tin nhắn mới tự cập nhật vài giây một lần.':'Cuộc trò chuyện chỉ bạn và dược sĩ nhà thuốc xem được.'}</span></div></div>
    {staff?<PharmacistDesk messages={messages} userName={userName} userInitials={userInitials}/>:<CustomerChat messages={messages} doctors={doctors}/>}
  </div>
}

function CustomerChat({messages,doctors}:{messages:LiveMessage[];doctors:Doctor[]}){
  const lastDoctorId=[...messages].reverse().find(m=>m.doctorId)?.doctorId
  const current=doctors.find(d=>String(d.id)===lastDoctorId)||null
  const [selected,setSelected]=useState<Doctor|null>(null)
  const [picking,setPicking]=useState(messages.length===0)
  const [input,setInput]=useState('')
  const [sending,setSending]=useState(false)
  const [error,setError]=useState('')
  const bottom=useRef<HTMLDivElement>(null)
  const doctor=picking?null:(selected||current||doctors[0]||null)
  useEffect(()=>{const box=bottom.current?.closest('.live-messages');box?.scrollTo({top:box.scrollHeight,behavior:'smooth'})},[messages.length,doctor?.id])
  async function send(e:FormEvent){
    e.preventDefault();const text=input.trim();if(!text||sending||!doctor)return
    setSending(true);setError('')
    try{await sendChat({text,doctorId:String(doctor.id)});setInput('')}catch(reason){setError(errorMessage(reason,'Không gửi được tin nhắn.'))}finally{setSending(false)}
  }
  if(doctor)return <div className="live-chat-layout card">
    <aside className="customer-conversations"><div className="live-sidebar-title"><strong>Trò chuyện của tôi</strong></div><button className="active"><span className={`doctor-avatar ${doctor.color}`}>{doctor.initials}<i/></span><div><strong>{doctor.name}</strong><small>{messages.at(-1)?.text||'Chưa có tin nhắn'}</small><time>{messages.at(-1)?.time}</time></div></button><div className="past-conversations"><Button variant="secondary" icon="users" onClick={()=>setPicking(true)}>Chọn dược sĩ khác</Button></div></aside>
    <section className="live-chat-main">
      <header className="live-chat-header"><span className={`doctor-avatar ${doctor.color}`}>{doctor.initials}<i className={doctor.status==='Đang trực tuyến'?'online':'offline'}/></span><div><strong>{doctor.name}</strong><small>{doctor.specialty} • {doctor.status}</small></div></header>
      <div className="live-disclaimer"><Icon name="help"/><span>Dược sĩ tư vấn cách dùng thuốc, không thay thế chẩn đoán của bác sĩ. Trường hợp khẩn cấp hãy gọi 115.</span></div>
      <LiveMessages messages={messages} bottom={bottom} viewer="customer" otherInitials={doctor.initials}/>
      <form className="live-composer" onSubmit={send}><input value={input} onChange={e=>setInput(e.target.value)} placeholder="Nhập tin nhắn cho dược sĩ..." maxLength={2000}/><button className="send-button" disabled={!input.trim()||sending}><Icon name="chevron"/></button>{error&&<small className="form-error">{error}</small>}</form>
    </section>
  </div>
  const online=doctors.filter(d=>d.status==='Đang trực tuyến')
  return <div className="doctor-directory"><section className="doctor-welcome card"><div><span className="doctor-welcome-icon"><Icon name="doctor" size={28}/></span><div><span>TƯ VẤN TRỰC TUYẾN</span><h2>Chat với dược sĩ</h2><p>Chọn một dược sĩ đang trực tuyến để bắt đầu trò chuyện.</p></div></div><div className="doctor-safety"><Icon name="shield"/><span>Không dùng chat cho trường hợp khẩn cấp. Hãy gọi 115 hoặc đến cơ sở y tế gần nhất.</span></div></section><div className="directory-toolbar"><div><h2>Danh sách dược sĩ</h2><p>{online.length} dược sĩ đang trực tuyến</p></div></div><section className="doctor-grid">{doctors.map(d=><article className={`doctor-card card ${selected?.id===d.id?'selected':''}`} key={d.id}><div className="doctor-card-top"><span className={`doctor-avatar large ${d.color}`}>{d.initials}<i className={d.status==='Đang trực tuyến'?'online':d.status==='Đang bận'?'busy':'offline'}/></span><Badge kind={d.status==='Đang trực tuyến'?'ok':d.status==='Đang bận'?'warning':'neutral'}>{d.status}</Badge></div><h3>{d.name}</h3><strong>{d.specialty}</strong><p>{d.experience}</p><div className="doctor-next"><Icon name="calendar"/><span>{d.next}</span></div><Button icon="doctor" disabled={d.status!=='Đang trực tuyến'} onClick={()=>{setSelected(d);setPicking(false)}}>{d.status==='Đang trực tuyến'?'Bắt đầu trò chuyện':'Hiện không khả dụng'}</Button></article>)}</section></div>
}

function PharmacistDesk({messages,userName,userInitials}:{messages:LiveMessage[];userName:string;userInitials:string}){
  const conversations:Conversation[]=useMemo(()=>{
    const groups=new Map<string,LiveMessage[]>()
    for(const m of messages){const key=m.customerId||'';if(!key)continue;groups.set(key,[...(groups.get(key)||[]),m])}
    return [...groups.entries()].map(([customerId,list])=>({customerId,customerName:list.find(m=>m.customerName)?.customerName||customerId,messages:list,waiting:waitingOf(list),last:list[list.length-1]})).sort((a,b)=>b.last.id-a.last.id)
  },[messages])
  const [filter,setFilter]=useState<'waiting'|'all'>('all')
  const [activeId,setActiveId]=useState('')
  const [input,setInput]=useState('')
  const [sending,setSending]=useState(false)
  const [error,setError]=useState('')
  const bottom=useRef<HTMLDivElement>(null)
  const shown=filter==='waiting'?conversations.filter(c=>c.waiting>0):conversations
  const active=conversations.find(c=>c.customerId===activeId)||shown[0]||conversations[0]
  const waitingTotal=conversations.filter(c=>c.waiting>0).length
  const mine=userInitials||initialsOf(userName)
  useEffect(()=>{const box=bottom.current?.closest('.live-messages');box?.scrollTo({top:box.scrollHeight,behavior:'smooth'})},[active?.customerId,active?.messages.length])
  async function send(e:FormEvent){
    e.preventDefault();const text=input.trim();if(!text||sending||!active)return
    setSending(true);setError('')
    try{await sendChat({text,customerId:active.customerId});setInput('')}catch(reason){setError(errorMessage(reason,'Không gửi được tin nhắn.'))}finally{setSending(false)}
  }
  return <div className="doctor-dashboard card">
    <aside className="doctor-dashboard-sidebar"><div className="doctor-account"><span className="doctor-avatar large green">{mine}<i className="online"/></span><div><strong>{userName}</strong><small>Dược sĩ tư vấn</small></div></div><nav><button className={filter==='waiting'?'active':''} onClick={()=>setFilter('waiting')}><Icon name="bell"/>Chờ phản hồi{waitingTotal>0&&<b>{waitingTotal}</b>}</button><button className={filter==='all'?'active':''} onClick={()=>setFilter('all')}><Icon name="users"/>Tất cả khách hàng <span>{conversations.length}</span></button></nav></aside>
    <section className="doctor-queue"><header><h2>Cuộc trò chuyện</h2><p>{conversations.length} khách hàng • {waitingTotal} đang chờ phản hồi</p></header>
      {shown.length===0?<p className="queue-history-label">{filter==='waiting'?'Không có khách nào đang chờ.':'Chưa có khách hàng nào nhắn tin.'}</p>:shown.map(c=><button key={c.customerId} className={`queue-item ${active?.customerId===c.customerId?'active':''}`} onClick={()=>setActiveId(c.customerId)}><span className="doctor-avatar blue">{initialsOf(c.customerName)}</span><div><strong>{c.customerName}</strong><small>{c.last.sender==='doctor'?'Bạn: ':''}{c.last.text}</small><time>{c.last.date&&c.last.date!==todayVN()?`${c.last.date} `:''}{c.last.time}</time></div>{c.waiting>0&&<b>{c.waiting}</b>}</button>)}
    </section>
    <section className="doctor-reply-panel">{active?<>
      <header className="doctor-patient-header"><span className="doctor-avatar blue">{initialsOf(active.customerName)}</span><div><strong>{active.customerName}</strong><small>Mã khách hàng {active.customerId}</small></div></header>
      <div className="patient-info-strip"><div><small>SỐ TIN NHẮN</small><strong>{active.messages.length}</strong></div><div><small>BẮT ĐẦU</small><strong>{active.messages[0].date||'—'}</strong></div><div><small>TRẠNG THÁI</small><strong>{active.waiting>0?`Chờ phản hồi (${active.waiting})`:'Đã phản hồi'}</strong></div></div>
      <LiveMessages messages={active.messages} bottom={bottom} viewer="doctor" otherInitials={initialsOf(active.customerName)}/>
      <form className="live-composer doctor-compose" onSubmit={send}><input value={input} onChange={e=>setInput(e.target.value)} placeholder={`Trả lời ${active.customerName}...`} maxLength={2000}/><button className="send-button" disabled={!input.trim()||sending}><Icon name="chevron"/></button>{error&&<small className="form-error">{error}</small>}</form>
    </>:<div className="conversation-ended"><Icon name="check"/><div><strong>Chưa có cuộc trò chuyện</strong><span>Khi khách hàng nhắn tin, cuộc trò chuyện sẽ hiện ở đây.</span></div></div>}</section>
  </div>
}

/** viewer = người đang xem: tin của mình bên phải (nền xanh), tin người kia bên trái kèm ảnh đại diện. */
function LiveMessages({messages,bottom,viewer,otherInitials}:{messages:LiveMessage[];bottom:React.RefObject<HTMLDivElement|null>;viewer:ChatParty;otherInitials:string}){
  return <div className="live-messages">{messages.length===0&&<div className="chat-date-divider"><span>Hãy gửi tin nhắn đầu tiên</span></div>}{messages.map((message,i)=>{const date=message.date||todayVN();const showDate=i===0||(messages[i-1].date||todayVN())!==date;const side=chatSide(message.sender,viewer);const avatar=message.sender==='doctor'?(message.staffName?initialsOf(message.staffName):otherInitials):(message.customerName?initialsOf(message.customerName):otherInitials);return <div key={message.id}>{showDate&&<div className="chat-date-divider"><span>{date===todayVN()?`Hôm nay, ${date}`:date}</span></div>}<div className={`live-message ${side}`}>{side==='theirs'&&<span className={`doctor-avatar small ${message.sender==='doctor'?'green':'blue'}`} title={message.sender==='doctor'?message.staffName:message.customerName}>{avatar}</span>}<div><div>{message.text}</div><time>{message.time}{side==='mine'&&<Icon name="check" size={11}/>}</time></div></div></div>})}<div ref={bottom}/></div>
}
