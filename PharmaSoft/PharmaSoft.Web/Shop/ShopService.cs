using System.Text.Json.Nodes;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

public record OrderLineRequest(string ProductId, int Quantity);
public record PlaceOrderRequest(List<OrderLineRequest>? Items, string? Name, string? Phone, string? Address, string? Note, string? PaymentMethod, string? PromotionCode, bool PrescriptionConfirmed);
public record CancelOrderRequest(string? Reason);

/// <summary>
/// Đặt hàng / hủy đơn của khách hàng được xử lý trên server: kiểm tra tồn kho, hạn dùng, thuốc kê đơn,
/// mã khuyến mãi rồi mới trừ kho. Khách hàng không được ghi trực tiếp vào danh sách sản phẩm hay đơn hàng.
/// </summary>
public class ShopService
{
    private readonly IDataStore _store;
    private readonly DataWriteLock _writeLock;

    public ShopService(IDataStore store, DataWriteLock writeLock) { _store = store; _writeLock = writeLock; }

    private async Task<JsonArray> LoadArrayAsync(string name) =>
        (await _store.GetAsync(name) is { } json ? JsonNode.Parse(json) as JsonArray : null) ?? new JsonArray();

    private async Task SaveAsync(string name, JsonArray value, string actor)
    {
        var old = await _store.GetAsync(name);
        var json = value.ToJsonString();
        await _store.SaveAsync(name, json, actor, AuditDiff.Compute(name, old, json, actor));
    }

    private static string Str(JsonNode? n, string key) => n?[key]?.GetValueKind() == System.Text.Json.JsonValueKind.String ? n[key]!.GetValue<string>() : n?[key]?.ToString() ?? "";
    private static double Num(JsonNode? n, string key) => n?[key] is JsonValue v && v.TryGetValue<double>(out var d) ? d : 0;
    private static bool Bool(JsonNode? n, string key) => n?[key] is JsonValue v && v.TryGetValue<bool>(out var b) && b;

    public static bool IsExpired(string expiry) => VnTime.ParseVnDate(expiry) is { } d && d < VnTime.Today;

    /// <summary>Trạng thái sản phẩm tính từ tồn kho và hạn dùng (giống deriveStatus ở giao diện).</summary>
    public static string DeriveStatus(double stock, string expiry, double minimum)
    {
        if (IsExpired(expiry)) return "Đã hết hạn";
        if (stock <= 0) return "Hết hàng";
        if (VnTime.ParseVnDate(expiry) is { } d && (d - VnTime.Today).TotalDays <= 90) return "Sắp hết hạn";
        if (stock < minimum) return "Sắp hết";
        return "Còn hàng";
    }

    private static string PromotionStatus(JsonNode p)
    {
        var status = Str(p, "status");
        if (status == "Tạm dừng") return "Tạm dừng";
        var end = VnTime.ParseVnDate(Str(p, "end"));
        var start = VnTime.ParseVnDate(Str(p, "start"));
        if ((end != null && end < VnTime.Today) || Num(p, "used") >= Num(p, "limit")) return "Đã kết thúc";
        if (start != null && start > VnTime.Today) return "Chưa bắt đầu";
        return status == "Đã kết thúc" ? "Đã kết thúc" : "Đang hoạt động";
    }

    /// <summary>Tính tiền giảm của mã khuyến mãi (giống evaluatePromotion ở giao diện).</summary>
    private static (bool Ok, string Code, double Amount, string Message) EvaluatePromotion(JsonArray promotions, string rawCode, List<(double Price, int Quantity, string Category)> lines)
    {
        var code = rawCode.Trim().ToUpperInvariant();
        var p = promotions.FirstOrDefault(x => Str(x, "code").ToUpperInvariant() == code);
        if (p == null) return (false, code, 0, "Mã khuyến mãi không tồn tại");
        var status = PromotionStatus(p);
        if (status == "Tạm dừng") return (false, code, 0, "Chương trình khuyến mãi đang tạm dừng");
        if (status == "Chưa bắt đầu") return (false, code, 0, $"Mã chỉ áp dụng từ ngày {Str(p, "start")}");
        if (status == "Đã kết thúc") return (false, code, 0, Num(p, "used") >= Num(p, "limit") ? "Mã đã hết lượt sử dụng" : $"Mã đã hết hạn từ ngày {Str(p, "end")}");
        var subtotal = lines.Sum(l => l.Price * l.Quantity);
        if (subtotal < Num(p, "minimum")) return (false, code, 0, $"Đơn hàng cần tối thiểu {Num(p, "minimum"):N0} VNĐ");
        var applies = Str(p, "applies");
        var baseAmount = applies.StartsWith("Danh mục ") ? lines.Where(l => l.Category == applies["Danh mục ".Length..]).Sum(l => l.Price * l.Quantity) : subtotal;
        if (baseAmount <= 0) return (false, code, 0, $"Mã chỉ áp dụng cho {applies.ToLowerInvariant()}");
        var raw = Str(p, "type") == "Theo phần trăm" ? baseAmount * Num(p, "value") / 100 : Num(p, "value");
        var capped = Num(p, "maximum") > 0 ? Math.Min(raw, Num(p, "maximum")) : raw;
        return (true, Str(p, "code"), Math.Round(Math.Min(capped, baseAmount)), "");
    }

    public async Task<AuthResult> PlaceOrderAsync(UserAccount user, PlaceOrderRequest req)
    {
        var items = (req.Items ?? new()).Where(i => i.Quantity > 0).GroupBy(i => i.ProductId).Select(g => new OrderLineRequest(g.Key, g.Sum(i => i.Quantity))).ToList();
        if (items.Count == 0) return AuthResult.Fail("Giỏ hàng đang trống.");
        if (string.IsNullOrWhiteSpace(req.Name) || string.IsNullOrWhiteSpace(req.Phone) || string.IsNullOrWhiteSpace(req.Address))
            return AuthResult.Fail("Vui lòng nhập đầy đủ họ tên, số điện thoại và địa chỉ nhận hàng.");
        var payment = req.PaymentMethod == "Chuyển khoản" ? "Chuyển khoản" : "COD";

        await _writeLock.Lock.WaitAsync();
        try
        {
            var products = await LoadArrayAsync("products");
            var resolved = new List<(OrderLineRequest Line, JsonNode Product)>();
            foreach (var line in items)
            {
                var product = products.FirstOrDefault(p => Str(p, "id") == line.ProductId);
                if (product == null || product["listed"] is JsonValue lv && lv.TryGetValue<bool>(out var listed) && !listed)
                    return AuthResult.Fail("Có sản phẩm trong giỏ không còn được bán. Vui lòng kiểm tra lại giỏ hàng.", 409);
                if (IsExpired(Str(product, "expiry"))) return AuthResult.Fail($"{Str(product, "name")} đã hết hạn sử dụng. Vui lòng xóa khỏi giỏ hàng.", 409);
                if (line.Quantity > Num(product, "stock")) return AuthResult.Fail($"{Str(product, "name")} chỉ còn {Num(product, "stock")} {Str(product, "unit")}. Vui lòng cập nhật giỏ hàng.", 409);
                resolved.Add((line, product));
            }
            var needsPrescription = resolved.Any(r => Bool(r.Product, "prescription"));
            if (needsPrescription && !req.PrescriptionConfirmed)
                return AuthResult.Fail("Đơn có thuốc kê đơn. Vui lòng xác nhận cung cấp đơn thuốc để dược sĩ kiểm tra.");

            var orderItems = new JsonArray();
            double subtotal = 0, productDiscount = 0;
            foreach (var (line, p) in resolved)
            {
                var price = Num(p, "price"); var discount = Num(p, "discount");
                subtotal += price * line.Quantity;
                productDiscount += price * line.Quantity * discount / 100;
                orderItems.Add(new JsonObject
                {
                    ["productId"] = Str(p, "id"), ["name"] = Str(p, "name"), ["unit"] = Str(p, "unit"), ["quantity"] = line.Quantity,
                    ["unitPrice"] = price, ["discount"] = discount, ["lineTotal"] = Math.Round(price * line.Quantity * (1 - discount / 100)),
                });
            }

            JsonArray? promotions = null;
            string code = ""; double codeDiscount = 0;
            if (!string.IsNullOrWhiteSpace(req.PromotionCode))
            {
                promotions = await LoadArrayAsync("promotions");
                var promo = EvaluatePromotion(promotions, req.PromotionCode, resolved.Select(r => (Num(r.Product, "price"), r.Line.Quantity, Str(r.Product, "category"))).ToList());
                if (!promo.Ok) return AuthResult.Fail($"Mã {promo.Code}: {promo.Message}");
                code = promo.Code; codeDiscount = promo.Amount;
            }

            var totalDiscount = Math.Round(productDiscount + codeDiscount);
            var shipping = subtotal - totalDiscount >= 500000 ? 0 : 30000;
            var now = VnTime.Now;
            var stamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString();
            var orders = await LoadArrayAsync("orders");
            var id = "DH" + stamp[^8..];
            while (orders.Any(o => Str(o, "id") == id)) id = "DH" + (long.Parse(id[2..]) + 1);
            var created = VnTime.Stamp(now);
            var order = new JsonObject
            {
                ["id"] = id, ["invoiceId"] = "HD" + id[2..], ["customerId"] = user.Id, ["customerName"] = req.Name!.Trim(),
                ["phone"] = req.Phone!.Trim(), ["address"] = req.Address!.Trim(), ["note"] = req.Note?.Trim() ?? "", ["createdAt"] = created,
                ["items"] = orderItems, ["subtotal"] = subtotal, ["promotionCode"] = codeDiscount > 0 ? code : "", ["discount"] = totalDiscount,
                ["shippingFee"] = shipping, ["surcharge"] = 0, ["total"] = subtotal - totalDiscount + shipping, ["paymentMethod"] = payment,
                ["paymentStatus"] = payment == "COD" ? "Chưa thanh toán" : "Chờ xác nhận",
                ["orderStatus"] = needsPrescription ? "Chờ dược sĩ kiểm tra đơn" : "Đã tiếp nhận",
                ["transactionId"] = payment == "Chuyển khoản" ? "GD" + stamp[^10..] : "",
                ["timeline"] = new JsonArray
                {
                    new JsonObject { ["time"] = created, ["label"] = "Đơn hàng được tạo", ["actor"] = user.Name },
                    new JsonObject { ["time"] = created, ["label"] = needsPrescription ? "Chờ kiểm tra đơn thuốc" : "Đã giữ tồn kho cho đơn hàng", ["actor"] = "Hệ thống PHARMASOFT" },
                },
            };

            foreach (var (line, p) in resolved)
            {
                var stock = Num(p, "stock") - line.Quantity;
                p["stock"] = stock;
                p["status"] = DeriveStatus(stock, Str(p, "expiry"), Num(p, "minimum"));
            }
            orders.Insert(0, order);

            await SaveAsync("products", products, user.Name);
            await SaveAsync("orders", orders, user.Name);
            if (promotions != null && codeDiscount > 0)
            {
                var promo = promotions.First(x => Str(x, "code").Equals(code, StringComparison.OrdinalIgnoreCase));
                promo!["used"] = Num(promo, "used") + 1;
                await SaveAsync("promotions", promotions, user.Name);
            }
            return AuthResult.Success(new { message = "Đặt hàng thành công.", order = JsonNode.Parse(order.ToJsonString()) });
        }
        finally { _writeLock.Lock.Release(); }
    }

    public async Task<AuthResult> CancelOrderAsync(UserAccount user, string id, string? reason)
    {
        reason = string.IsNullOrWhiteSpace(reason) ? "Khách hàng yêu cầu hủy" : reason.Trim();
        await _writeLock.Lock.WaitAsync();
        try
        {
            var orders = await LoadArrayAsync("orders");
            var order = orders.FirstOrDefault(o => Str(o, "id") == id);
            if (order == null) return AuthResult.Fail("Không tìm thấy đơn hàng.", 404);
            if (user.Role == Roles.Customer && Str(order, "customerId") != user.Id) return AuthResult.Fail("Bạn không có quyền hủy đơn hàng này.", 403);
            var status = Str(order, "orderStatus");
            if (status == "Đã hủy") return AuthResult.Fail("Đơn hàng đã được hủy trước đó.", 409);
            if (status == "Hoàn tất" || Str(order, "paymentStatus").ToLowerInvariant().Contains("hoàn tiền"))
                return AuthResult.Fail("Đơn đã hoàn tất hoặc đã hoàn tiền, không thể hủy. Vui lòng dùng chức năng Trả hàng.", 409);

            var products = await LoadArrayAsync("products");
            foreach (var line in order["items"] as JsonArray ?? new JsonArray())
            {
                var p = products.FirstOrDefault(x => Str(x, "id") == Str(line, "productId"));
                if (p == null) continue;
                var stock = Num(p, "stock") + Num(line, "quantity");
                p["stock"] = stock;
                p["status"] = DeriveStatus(stock, Str(p, "expiry"), Num(p, "minimum"));
            }
            order["orderStatus"] = "Đã hủy";
            order["paymentStatus"] = "Đơn đã hủy";
            order["cancelReason"] = reason;
            (order["timeline"] as JsonArray)?.Add(new JsonObject { ["time"] = VnTime.Stamp(VnTime.Now), ["label"] = $"Đã hủy: {reason}", ["actor"] = user.Name });

            await SaveAsync("products", products, user.Name);
            await SaveAsync("orders", orders, user.Name);
            return AuthResult.Success(new { message = "Đã hủy đơn và hoàn lại tồn kho." });
        }
        finally { _writeLock.Lock.Release(); }
    }
}
