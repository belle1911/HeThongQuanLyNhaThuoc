'use client'

import { createContext, ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { SessionUser } from './roles'
import { reload, usePersistentState } from '@/lib/persist'
import { api, errorMessage } from '@/lib/api'

/**
 * Sản phẩm và đơn hàng lấy từ máy chủ (collection "products", "orders").
 * - Nhân viên: thêm/sửa sản phẩm, đơn POS... lưu qua API dữ liệu (server kiểm tra quyền).
 * - Khách hàng: đặt / hủy đơn qua /api/shop, server kiểm tra tồn kho, hạn dùng, mã khuyến mãi rồi mới trừ kho.
 * - Giỏ hàng lưu riêng trên trình duyệt theo từng tài khoản.
 */
export type DemoProduct={
  id:string;name:string;barcode:string;image?:string;ingredient:string;category:string;unit:string;purchase:number;price:number;stock:number;expiry:string;status:string;manufacturer:string;origin:string;form:string;strength:string;minimum:number;description:string;color:string;listed?:boolean;featured?:boolean;newArrival?:boolean;discount?:number;prescription?:boolean;
  /** Ngừng kinh doanh (xóa mềm vì đã phát sinh giao dịch) */
  discontinued?:boolean
}
export type CartLine={productId:string;quantity:number}
export type DemoOrder={
  id:string;invoiceId:string;customerId:string;customerName:string;phone:string;address:string;note:string;createdAt:string;items:Array<{productId:string;name:string;unit:string;quantity:number;unitPrice:number;discount:number;lineTotal:number}>;subtotal:number;promotionCode:string;discount:number;shippingFee:number;surcharge:number;total:number;paymentMethod:'COD'|'Chuyển khoản'|'Tiền mặt'|'Thanh toán QR';paymentStatus:string;orderStatus:string;transactionId:string;timeline:Array<{time:string;label:string;actor:string}>;cancelReason?:string;
  /** Nhân viên bán (đơn tại quầy POS) */
  employee?:string
}

/** Đọc ngày dạng DD/MM/YYYY. Trả về null nếu không phải ngày (vd: "Không áp dụng"). */
export function parseVnDate(value:string):Date|null{
  const match=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((value||'').trim())
  if(!match)return null
  const date=new Date(Number(match[3]),Number(match[2])-1,Number(match[1]))
  return Number.isNaN(date.getTime())?null:date
}
function startOfToday(){const now=new Date();return new Date(now.getFullYear(),now.getMonth(),now.getDate())}
/** Thuốc đã hết hạn khi ngày hết hạn nhỏ hơn hôm nay (theo giờ máy). */
export function isExpired(expiry:string):boolean{
  const date=parseVnDate(expiry)
  return !!date&&date<startOfToday()
}
/** Trạng thái hiển thị tính từ tồn kho và hạn dùng thực tế. */
export function deriveStatus(product:Pick<DemoProduct,'stock'|'expiry'|'minimum'>):string{
  if(isExpired(product.expiry))return 'Đã hết hạn'
  if(product.stock<=0)return 'Hết hàng'
  const date=parseVnDate(product.expiry)
  if(date&&date.getTime()-startOfToday().getTime()<=90*24*3600*1000)return 'Sắp hết hạn'
  if(product.stock<product.minimum)return 'Sắp hết'
  return 'Còn hàng'
}
/** Đơn đã hoàn tất (đã giao/đã bán tại quầy) hoặc đã hủy thì không được hủy nữa, chỉ được trả hàng. */
export function canCancelOrder(order:DemoOrder):boolean{
  return !['Hoàn tất','Đã hủy','Đang giao hàng'].includes(order.orderStatus)&&!order.paymentStatus.toLowerCase().includes('hoàn tiền')
}

type Result={ok:boolean;message:string}
type CommerceContextValue={
  products:DemoProduct[];setProducts:React.Dispatch<React.SetStateAction<DemoProduct[]>>;cart:CartLine[];orders:DemoOrder[];
  addToCart:(productId:string)=>Result;updateCart:(productId:string,quantity:number)=>void;clearCart:()=>void;
  placeOrder:(data:{name:string;phone:string;address:string;note:string;paymentMethod:'COD'|'Chuyển khoản';promotionCode:string;prescriptionConfirmed:boolean})=>Promise<Result&{order?:DemoOrder}>;
  cancelOrder:(id:string,reason:string)=>Promise<Result>;
  addOrder:(order:DemoOrder)=>void;
  /** Cộng/trừ tồn kho bán hàng của một thuốc (tìm theo mã, nếu không có thì theo tên). */
  adjustStock:(match:{id?:string;name?:string},delta:number)=>boolean;
}
const CommerceContext=createContext<CommerceContextValue|null>(null)
const EMPTY_PRODUCTS:DemoProduct[]=[]
const EMPTY_ORDERS:DemoOrder[]=[]
const cartKey=(userId:string)=>`pharmasoft-cart-${userId}`

export function DemoCommerceProvider({user,children}:{user:SessionUser;children:ReactNode}){
  const [products,setProducts]=usePersistentState<DemoProduct[]>('products',EMPTY_PRODUCTS)
  const [orders,setOrders]=usePersistentState<DemoOrder[]>('orders',EMPTY_ORDERS)
  const [cart,setCart]=useState<CartLine[]>(()=>{try{const v=JSON.parse(localStorage.getItem(cartKey(user.id))||'[]');return Array.isArray(v)?v:[]}catch{return[]}})
  const placing=useRef(false)

  useEffect(()=>{try{localStorage.setItem(cartKey(user.id),JSON.stringify(cart))}catch{}},[cart,user.id])

  function addToCart(productId:string){const product=products.find(item=>item.id===productId);if(product&&isExpired(product.expiry))return{ok:false,message:'Sản phẩm đã hết hạn sử dụng, không thể bán.'};if(!product||product.listed===false||product.stock<=0)return{ok:false,message:'Sản phẩm hiện không khả dụng.'};const current=cart.find(item=>item.productId===productId)?.quantity||0;if(current>=product.stock)return{ok:false,message:'Số lượng trong giỏ đã đạt mức tồn kho.'};setCart(existing=>existing.some(item=>item.productId===productId)?existing.map(item=>item.productId===productId?{...item,quantity:item.quantity+1}:item):[...existing,{productId,quantity:1}]);return{ok:true,message:'Đã thêm sản phẩm vào giỏ.'}}
  function updateCart(productId:string,quantity:number){const product=products.find(item=>item.id===productId);if(quantity<=0){setCart(items=>items.filter(item=>item.productId!==productId));return}setCart(items=>items.map(item=>item.productId===productId?{...item,quantity:Math.min(quantity,product?.stock||0)}:item).filter(item=>item.quantity>0))}
  function clearCart(){setCart([])}
  function addOrder(order:DemoOrder){
    // Chỉ cập nhật khi trùng đúng mã đơn; không ghi đè đơn khác chỉ vì trùng mã hóa đơn
    setOrders(current=>current.some(o=>o.id===order.id)?current.map(o=>o.id===order.id?order:o):[order,...current])
  }
  function adjustStock(match:{id?:string;name?:string},delta:number){
    const target=products.find(item=>(match.id&&item.id===match.id))||products.find(item=>match.name&&item.name.trim().toLowerCase()===match.name.trim().toLowerCase())
    if(!target||!delta)return false
    setProducts(current=>current.map(product=>{if(product.id!==target.id)return product;const stock=Math.max(0,product.stock+delta);return{...product,stock,status:deriveStatus({...product,stock})}}))
    return true
  }
  async function placeOrder(data:{name:string;phone:string;address:string;note:string;paymentMethod:'COD'|'Chuyển khoản';promotionCode:string;prescriptionConfirmed:boolean}){
    if(placing.current)return{ok:false,message:'Đơn hàng đang được xử lý. Vui lòng không gửi lại.'}
    if(!cart.length)return{ok:false,message:'Giỏ hàng đang trống.'}
    placing.current=true
    try{
      const res=await api<{message:string;order:DemoOrder}>('/shop/orders',{body:{...data,items:cart.map(line=>({productId:line.productId,quantity:line.quantity}))}})
      setCart([])
      await reload('products','orders','pos-customers')
      return{ok:true,message:res.message,order:res.order}
    }catch(reason){
      await reload('products')
      return{ok:false,message:errorMessage(reason,'Không đặt được đơn hàng.')}
    }finally{placing.current=false}
  }
  async function cancelOrder(id:string,reason:string){
    try{
      const res=await api<{message:string}>(`/shop/orders/${encodeURIComponent(id)}/cancel`,{body:{reason}})
      await reload('products','orders')
      return{ok:true,message:res.message}
    }catch(error){return{ok:false,message:errorMessage(error,'Không hủy được đơn hàng.')}}
  }
  return <CommerceContext.Provider value={{products,setProducts,cart,orders,addToCart,updateCart,clearCart,placeOrder,cancelOrder,addOrder,adjustStock}}>{children}</CommerceContext.Provider>
}
export function useDemoCommerce(){const value=useContext(CommerceContext);if(!value)throw new Error('DemoCommerceProvider is missing');return value}
