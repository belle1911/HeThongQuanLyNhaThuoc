using System.Text.Json.Nodes;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

public record OrderLineRequest(string ProductId, int Quantity);
public record PlaceOrderRequest(List<OrderLineRequest>? Items, string? Name, string? Phone, string? Address, string? Note, string? PaymentMethod, string? PromotionCode, bool PrescriptionConfirmed);
public record CancelOrderRequest(string? Reason);
public record PosCheckoutRequest(List<OrderLineRequest>? Items, string? CustomerId, string? PaymentMethod, double Paid, string? PromotionCode, string? Reference = null);
public record OrderStatusRequest(string? Action, string? Note);
public record ChatSendRequest(string? Text, string? CustomerId, string? DoctorId);
public record PromotionCheckRequest(string? Code, List<OrderLineRequest>? Items, string? CustomerId);

/// <summary>
/// Nghiệp vụ bán hàng xử lý trên server trong cùng một khóa ghi (tương đương transaction):
/// - Khách đặt / hủy đơn online, nhân viên thanh toán tại quầy (POS).
/// - Trừ tồn theo lô, lô hết hạn sớm nhất xuất trước (FEFO); hủy đơn hoàn lại đúng lô đã trừ.
/// - Xử lý trạng thái đơn online (duyệt đơn thuốc, giao hàng, hoàn tất, xác nhận thanh toán).
/// - Tự tạo thông báo: đơn mới, thuốc xuống dưới mức tồn tối thiểu, đơn của khách đổi trạng thái.
/// </summary>
public partial class ShopService
{
    private readonly IDataStore _store;
    private readonly DataWriteLock _writeLock;

    public ShopService(IDataStore store, DataWriteLock writeLock) { _store = store; _writeLock = writeLock; }

    // ───────────────────────── Tiện ích JSON ─────────────────────────

    private async Task<JsonArray> LoadArrayAsync(string name) =>
        (await _store.GetAsync(name) is { } json ? JsonNode.Parse(json) as JsonArray : null) ?? new JsonArray();

    private async Task SaveAsync(string name, JsonArray value, string actor)
    {
        var old = await _store.GetAsync(name);
        var json = value.ToJsonString();
        await _store.SaveAsync(name, json, actor, AuditDiff.Compute(name, old, json, actor));
    }

    public static string Str(JsonNode? n, string key) => n?[key] is JsonValue v ? (v.TryGetValue<string>(out var s) ? s : v.ToString()) : "";
    /// <summary>Đọc số (kể cả giá trị tạo trong code kiểu int/long/decimal, không chỉ số đọc từ JSON).</summary>
    public static double Num(JsonNode? n, string key)
    {
        if (n?[key] is not JsonValue v) return 0;
        if (v.TryGetValue<double>(out var d)) return d;
        return double.TryParse(v.ToJsonString(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out d) ? d : 0;
    }
    internal static bool Bool(JsonNode? n, string key) => n?[key] is JsonValue v && v.TryGetValue<bool>(out var b) && b;
    private static string Digits(string? s) => new((s ?? "").Where(char.IsDigit).ToArray());
    /// <summary>Tiền kiểu Việt Nam: 126.000 VNĐ.</summary>
    internal static string Money(double v) => $"{Math.Round(v):N0} VNĐ".Replace(',', '.');

    public static bool IsExpired(string expiry) => VnTime.ParseVnDate(expiry) is { } d && d < VnTime.Today;

    /// <summary>Trạng thái tính từ tồn kho và hạn dùng (giống deriveStatus ở giao diện).</summary>
    public static string DeriveStatus(double stock, string expiry, double minimum)
    {
        if (IsExpired(expiry)) return "Đã hết hạn";
        if (stock <= 0) return "Hết hàng";
        if (VnTime.ParseVnDate(expiry) is { } d && (d - VnTime.Today).TotalDays <= 90) return "Sắp hết hạn";
        if (stock < minimum) return "Sắp hết";
        return "Còn hàng";
    }

    // ───────────────────────── Tồn kho theo lô (FEFO) ─────────────────────────

    private static bool SameProduct(JsonNode? lot, JsonNode product) =>
        Str(lot, "id") == Str(product, "id") || Str(lot, "name").Trim().Equals(Str(product, "name").Trim(), StringComparison.OrdinalIgnoreCase);

    /// <summary>Trừ số lượng khỏi các lô còn hạn của thuốc, lô hết hạn sớm nhất trước. Trả về danh sách lô đã trừ.</summary>
    internal static JsonArray AllocateLots(JsonArray stock, JsonNode product, int quantity)
    {
        var allocations = new JsonArray();
        var lots = stock.Where(l => SameProduct(l, product) && Num(l, "quantity") > 0 && !IsExpired(Str(l, "expiry")))
            .OrderBy(l => VnTime.ParseVnDate(Str(l, "expiry")) ?? DateTime.MaxValue).ToList();
        var remaining = quantity;
        foreach (var lot in lots)
        {
            if (remaining <= 0) break;
            var take = (int)Math.Min(remaining, Num(lot, "quantity"));
            SetLotQuantity(lot!, Num(lot, "quantity") - take);
            allocations.Add(new JsonObject { ["batch"] = Str(lot, "batch"), ["warehouse"] = Str(lot, "warehouse"), ["quantity"] = take, ["expiry"] = Str(lot, "expiry") });
            remaining -= take;
        }
        return allocations;
    }

    /// <summary>Hoàn lại số lượng vào đúng các lô đã trừ khi bán.</summary>
    internal static void RestoreLots(JsonArray stock, JsonNode? item)
    {
        foreach (var a in item?["lots"] as JsonArray ?? new JsonArray())
        {
            var lot = stock.FirstOrDefault(l => Str(l, "batch") == Str(a, "batch") && Str(l, "warehouse") == Str(a, "warehouse"));
            if (lot != null) SetLotQuantity(lot, Num(lot, "quantity") + Num(a, "quantity"));
        }
    }

    private static void SetLotQuantity(JsonNode lot, double quantity)
    {
        lot["quantity"] = quantity;
        lot["status"] = DeriveStatus(quantity, Str(lot, "expiry"), Num(lot, "minimum"));
    }

    // ───────────────────────── Thông báo tự động ─────────────────────────

    /// <summary>Thêm thông báo. customerId: chỉ khách hàng đó thấy; để trống: dành cho nhân viên.</summary>
    private static void AddNotice(JsonArray notices, string type, string title, string description, string icon, string tone, string record, string detail, string? customerId = null)
    {
        var now = VnTime.Now;
        var id = notices.Select(n => Num(n, "id")).DefaultIfEmpty(0).Max() + 1;
        var notice = new JsonObject
        {
            ["id"] = id, ["type"] = type, ["title"] = title, ["description"] = description, ["time"] = now.ToString("HH:mm"),
            ["date"] = now.ToString("dd/MM/yyyy, HH:mm"), ["read"] = false, ["icon"] = icon, ["tone"] = tone, ["record"] = record, ["detail"] = detail,
        };
        if (customerId != null) notice["customerId"] = customerId;
        notices.Insert(0, notice);
    }

    /// <summary>Báo cho nhân viên khi một thuốc vừa xuống dưới mức tồn tối thiểu.</summary>
    private static void NoticeLowStock(JsonArray notices, JsonNode product, double before)
    {
        var after = Num(product, "stock"); var min = Num(product, "minimum");
        if (before >= min && after < min)
            AddNotice(notices, "Thuốc sắp hết hàng", $"{Str(product, "name")} dưới mức tồn tối thiểu", $"Còn {after} {Str(product, "unit")} (tối thiểu {min}).",
                "archive", "amber", Str(product, "id"), "Tồn kho vừa giảm do bán hàng. Vui lòng kiểm tra và lập phiếu nhập bổ sung.");
    }

    // ───────────────────────── Khuyến mãi (quy tắc trong PromotionEngine) ─────────────────────────

    private static List<PromotionLine> LinesOf(IEnumerable<(OrderLineRequest Line, JsonNode Product)> resolved) =>
        resolved.Select(r => new PromotionLine(Str(r.Product, "id"), Str(r.Product, "category"), Num(r.Product, "price"), r.Line.Quantity, Num(r.Product, "discount"))).ToList();

    /// <summary>Kiểm tra mã khi tạo đơn. Trả về lỗi (nếu có), danh sách khuyến mãi để cập nhật lượt dùng, mã và số tiền giảm.</summary>
    private async Task<(AuthResult? Error, JsonArray? Promotions, string Code, double Amount)> ApplyPromotionAsync(string? rawCode, List<(OrderLineRequest Line, JsonNode Product)> resolved, PromotionCustomer? customer, JsonArray orders)
    {
        if (string.IsNullOrWhiteSpace(rawCode)) return (null, null, "", 0);
        var promotions = await LoadArrayAsync("promotions");
        var r = PromotionEngine.Evaluate(promotions, rawCode, LinesOf(resolved), customer, orders);
        return r.Ok ? (null, promotions, r.Code, r.Amount) : (AuthResult.Fail($"Mã {r.Code}: {r.Message}"), null, "", 0);
    }

    private static PromotionCustomer? PosCustomer(JsonNode? c) => c == null ? null : new PromotionCustomer(Str(c, "id"), Str(c, "phone"));

    /// <summary>Kiểm tra trước mã khuyến mãi cho giỏ hàng (không trừ lượt). Khách hàng dùng chính tài khoản; nhân viên truyền mã khách POS.</summary>
    public async Task<AuthResult> CheckPromotionAsync(UserAccount user, PromotionCheckRequest req)
    {
        var items = Normalize(req.Items);
        var products = await LoadArrayAsync("products");
        var resolved = new List<(OrderLineRequest Line, JsonNode Product)>();
        foreach (var line in items)
            if (products.FirstOrDefault(p => Str(p, "id") == line.ProductId) is { } p) resolved.Add((line, p));
        PromotionCustomer? customer;
        if (user.Role == Auth.Roles.Customer) customer = new PromotionCustomer(user.Id, user.Phone);
        else customer = string.IsNullOrWhiteSpace(req.CustomerId) ? null : PosCustomer((await LoadArrayAsync("pos-customers")).FirstOrDefault(c => Str(c, "id") == req.CustomerId));
        var r = PromotionEngine.Evaluate(await LoadArrayAsync("promotions"), req.Code ?? "", LinesOf(resolved), customer, await LoadArrayAsync("orders"));
        return AuthResult.Success(new { ok = r.Ok, code = r.Code, amount = r.Amount, eligibleAmount = r.Base, label = r.Label, message = r.Ok ? $"Áp dụng mã {r.Code}: giảm {r.Amount:N0} VNĐ".Replace(',', '.') : r.Message });
    }

    /// <summary>Các mã đang hoạt động (thông tin công khai cho khách hàng).</summary>
    public async Task<object> AvailablePromotionsAsync()
    {
        var products = await LoadArrayAsync("products");
        return (await LoadArrayAsync("promotions")).Where(p => p != null && PromotionEngine.StatusOf(p) == "Đang hoạt động").Select(p => PromotionEngine.PublicView(p!, products)).ToList();
    }

    /// <summary>Hủy đơn thì trả lại 1 lượt dùng cho mã đã áp dụng.</summary>
    private async Task RestorePromotionUseAsync(JsonNode order, string actor)
    {
        if (Str(order, "promotionCode") is not { Length: > 0 } code) return;
        var promotions = await LoadArrayAsync("promotions");
        if (promotions.FirstOrDefault(x => Str(x, "code").Equals(code, StringComparison.OrdinalIgnoreCase)) is not { } promo) return;
        promo["used"] = Math.Max(0, Num(promo, "used") - 1);
        await SaveAsync("promotions", promotions, actor);
    }

    // ───────────────────────── Kiểm tra giỏ hàng ─────────────────────────

    private static List<OrderLineRequest> Normalize(List<OrderLineRequest>? items) =>
        (items ?? new()).Where(i => i.Quantity > 0 && !string.IsNullOrWhiteSpace(i.ProductId))
            .GroupBy(i => i.ProductId).Select(g => new OrderLineRequest(g.Key, g.Sum(i => i.Quantity))).ToList();

    /// <summary>Tìm sản phẩm và kiểm tra còn bán / còn hạn / đủ tồn. Trả về lỗi hoặc danh sách đã khớp.</summary>
    private static (string? Error, List<(OrderLineRequest Line, JsonNode Product)> Resolved) Resolve(JsonArray products, List<OrderLineRequest> items, bool requireListed)
    {
        var resolved = new List<(OrderLineRequest, JsonNode)>();
        foreach (var line in items)
        {
            var product = products.FirstOrDefault(p => Str(p, "id") == line.ProductId);
            if (product == null || Bool(product, "discontinued") || (requireListed && product["listed"] is JsonValue lv && lv.TryGetValue<bool>(out var listed) && !listed))
                return ("Có sản phẩm không còn được bán. Vui lòng kiểm tra lại.", resolved);
            if (IsExpired(Str(product, "expiry"))) return ($"{Str(product, "name")} đã hết hạn sử dụng, không được bán.", resolved);
            if (line.Quantity > Num(product, "stock")) return ($"{Str(product, "name")} chỉ còn {Num(product, "stock")} {Str(product, "unit")} trong kho.", resolved);
            resolved.Add((line, product));
        }
        return (null, resolved);
    }

    /// <summary>Trừ tồn sản phẩm + lô, tạo dòng hàng của đơn (kèm lô đã trừ).</summary>
    private static (JsonArray Items, double Subtotal, double ProductDiscount) TakeStock(List<(OrderLineRequest Line, JsonNode Product)> resolved, JsonArray stock, JsonArray notices)
    {
        var items = new JsonArray();
        double subtotal = 0, productDiscount = 0;
        foreach (var (line, p) in resolved)
        {
            var price = Num(p, "price"); var discount = Num(p, "discount");
            subtotal += price * line.Quantity;
            productDiscount += price * line.Quantity * discount / 100;
            var before = Num(p, "stock");
            var after = before - line.Quantity;
            p["stock"] = after;
            p["status"] = DeriveStatus(after, Str(p, "expiry"), Num(p, "minimum"));
            NoticeLowStock(notices, p, before);
            items.Add(new JsonObject
            {
                ["productId"] = Str(p, "id"), ["name"] = Str(p, "name"), ["unit"] = Str(p, "unit"), ["quantity"] = line.Quantity,
                ["unitPrice"] = price, ["discount"] = discount, ["lineTotal"] = Math.Round(price * line.Quantity * (1 - discount / 100)),
                ["lots"] = AllocateLots(stock, p, line.Quantity),
            });
        }
        return (items, subtotal, productDiscount);
    }

    private static string NewOrderId(JsonArray orders, string prefix = "")
    {
        var stamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        string id;
        do { id = $"DH{prefix}{stamp.ToString()[^8..]}"; stamp++; } while (orders.Any(o => Str(o, "id") == id || Str(o, "invoiceId") == "HD" + id[2..]));
        return id;
    }

    // ───────────────────────── Khách hàng đặt hàng online ─────────────────────────

    public async Task<AuthResult> PlaceOrderAsync(UserAccount user, PlaceOrderRequest req)
    {
        var items = Normalize(req.Items);
        if (items.Count == 0) return AuthResult.Fail("Giỏ hàng đang trống.");
        if (string.IsNullOrWhiteSpace(req.Name) || string.IsNullOrWhiteSpace(req.Phone) || string.IsNullOrWhiteSpace(req.Address))
            return AuthResult.Fail("Vui lòng nhập đầy đủ họ tên, số điện thoại và địa chỉ nhận hàng.");
        var payment = req.PaymentMethod == "Chuyển khoản" ? "Chuyển khoản" : "COD";

        await _writeLock.Lock.WaitAsync();
        try
        {
            var products = await LoadArrayAsync("products");
            var stock = await LoadArrayAsync("inventory-stock");
            // Lô có thể vừa hết hạn trong lúc server đang chạy: tồn bán được và hạn dùng của sản phẩm tính lại theo lô trước khi kiểm tra
            DataMaintenance.ReconcileStock(products, stock);
            var (error, resolved) = Resolve(products, items, requireListed: true);
            if (error != null) return AuthResult.Fail(error, 409);
            var needsPrescription = resolved.Any(r => Bool(r.Product, "prescription"));
            if (needsPrescription && !req.PrescriptionConfirmed)
                return AuthResult.Fail("Đơn có thuốc kê đơn. Vui lòng xác nhận cung cấp đơn thuốc để dược sĩ kiểm tra.");

            var orders = await LoadArrayAsync("orders");
            var (promoError, promotions, code, codeDiscount) = await ApplyPromotionAsync(req.PromotionCode, resolved, new PromotionCustomer(user.Id, user.Phone), orders);
            if (promoError != null) return promoError;

            var notices = await LoadArrayAsync("notices");
            var (orderItems, subtotal, productDiscount) = TakeStock(resolved, stock, notices);
            var totalDiscount = Math.Round(productDiscount + codeDiscount);
            var shipping = subtotal - totalDiscount >= 500000 ? 0 : 30000;
            var created = VnTime.Stamp(VnTime.Now);
            var id = NewOrderId(orders);
            var order = new JsonObject
            {
                ["id"] = id, ["invoiceId"] = "HD" + id[2..], ["customerId"] = user.Id, ["customerName"] = req.Name!.Trim(),
                ["phone"] = req.Phone!.Trim(), ["address"] = req.Address!.Trim(), ["note"] = req.Note?.Trim() ?? "", ["createdAt"] = created,
                ["items"] = orderItems, ["subtotal"] = subtotal, ["promotionCode"] = codeDiscount > 0 ? code : "", ["discount"] = totalDiscount,
                ["shippingFee"] = shipping, ["surcharge"] = 0, ["total"] = subtotal - totalDiscount + shipping, ["paymentMethod"] = payment,
                ["paymentStatus"] = payment == "COD" ? "Chưa thanh toán" : "Chờ xác nhận",
                ["orderStatus"] = needsPrescription ? "Chờ dược sĩ kiểm tra đơn" : "Đã tiếp nhận",
                ["transactionId"] = payment == "Chuyển khoản" ? "GD" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString()[^10..] : "",
                ["timeline"] = new JsonArray
                {
                    new JsonObject { ["time"] = created, ["label"] = "Đơn hàng được tạo", ["actor"] = user.Name },
                    new JsonObject { ["time"] = created, ["label"] = needsPrescription ? "Chờ dược sĩ kiểm tra đơn thuốc" : "Đã giữ tồn kho cho đơn hàng", ["actor"] = "Hệ thống PHARMASOFT" },
                },
            };
            orders.Insert(0, order);
            AddNotice(notices, "Đơn hàng mới", $"Đơn hàng online {id} vừa được tạo", $"{req.Name!.Trim()} • {Money(order["total"]!.GetValue<double>())} • {payment}",
                "cart", "blue", id, needsPrescription ? "Đơn có thuốc kê đơn, cần dược sĩ kiểm tra trước khi giao." : "Vui lòng xác nhận và chuẩn bị giao hàng.");

            await SaveAsync("products", products, user.Name);
            await SaveAsync("inventory-stock", stock, user.Name);
            await SaveAsync("orders", orders, user.Name);
            await SaveAsync("notices", notices, user.Name);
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
            if (status is "Hoàn tất" or "Đang giao hàng" || Str(order, "paymentStatus").ToLowerInvariant().Contains("hoàn tiền"))
                return AuthResult.Fail(status == "Đang giao hàng" ? "Đơn đang được giao, không thể hủy." : "Đơn đã hoàn tất hoặc đã hoàn tiền, không thể hủy. Vui lòng dùng chức năng Trả hàng.", 409);

            var products = await LoadArrayAsync("products");
            var stock = await LoadArrayAsync("inventory-stock");
            foreach (var line in order["items"] as JsonArray ?? new JsonArray())
            {
                var p = products.FirstOrDefault(x => Str(x, "id") == Str(line, "productId"));
                if (p != null)
                {
                    var after = Num(p, "stock") + Num(line, "quantity");
                    p["stock"] = after;
                    p["status"] = DeriveStatus(after, Str(p, "expiry"), Num(p, "minimum"));
                }
                RestoreLots(stock, line);
            }
            // Lô vừa nhận lại có thể đã hết hạn: tính lại tồn bán được của sản phẩm theo lô
            DataMaintenance.ReconcileStock(products, stock);
            // Đơn đã nhận tiền (chuyển khoản đã xác nhận) thì phải hoàn tiền cho khách, không chỉ đánh dấu hủy
            var paid = Str(order, "paymentStatus") == "Đã thanh toán";
            order["orderStatus"] = "Đã hủy";
            order["paymentStatus"] = paid ? "Chờ hoàn tiền" : "Đơn đã hủy";
            order["cancelReason"] = reason;
            var timeline = order["timeline"] as JsonArray ?? new JsonArray();
            order["timeline"] = timeline;
            timeline.Add(new JsonObject { ["time"] = VnTime.Stamp(VnTime.Now), ["label"] = $"Đã hủy: {reason}", ["actor"] = user.Name });
            if (paid) timeline.Add(new JsonObject { ["time"] = VnTime.Stamp(VnTime.Now), ["label"] = $"Chờ hoàn {Money(Num(order, "total"))} cho khách hàng", ["actor"] = "Hệ thống PHARMASOFT" });

            var notices = await LoadArrayAsync("notices");
            var refundNote = paid ? $" Đơn đã thanh toán {Money(Num(order, "total"))}, cần hoàn tiền cho khách." : "";
            if (user.Role == Roles.Customer)
                AddNotice(notices, "Đơn hàng bị hủy", $"Khách hàng hủy đơn {id}", reason, "close", "red", id, "Tồn kho của đơn đã được hoàn lại tự động." + refundNote);
            else if (Str(order, "customerId") is { Length: > 0 } cid && !cid.StartsWith("KL"))
                AddNotice(notices, "Đơn hàng bị hủy", $"Đơn hàng {id} đã bị hủy", reason, "close", "red", id,
                    "Nhà thuốc đã hủy đơn hàng của bạn." + (paid ? $" Số tiền {Money(Num(order, "total"))} sẽ được hoàn lại cho bạn." : " Vui lòng liên hệ để biết thêm chi tiết."), cid);

            await SaveAsync("products", products, user.Name);
            await SaveAsync("inventory-stock", stock, user.Name);
            await SaveAsync("orders", orders, user.Name);
            await SaveAsync("notices", notices, user.Name);
            await RestorePromotionUseAsync(order, user.Name);
            var cancelMessage = Str(order, "promotionCode").Length > 0 ? "Đã hủy đơn, hoàn lại tồn kho và lượt dùng mã khuyến mãi." : "Đã hủy đơn và hoàn lại tồn kho.";
            return AuthResult.Success(new { message = cancelMessage + (paid ? $" Đơn chờ hoàn {Money(Num(order, "total"))} cho khách." : "") });
        }
        finally { _writeLock.Lock.Release(); }
    }

    // ───────────────────────── Chat dược sĩ ─────────────────────────

    /// <summary>
    /// Gửi tin nhắn chat. Mỗi khách hàng có cuộc trò chuyện riêng (theo customerId):
    /// khách hàng chỉ gửi vào cuộc trò chuyện của mình; dược sĩ / quản trị viên trả lời một khách đã nhắn trước.
    /// </summary>
    public async Task<AuthResult> SendChatAsync(UserAccount user, ChatSendRequest req)
    {
        var text = req.Text?.Trim() ?? "";
        if (text.Length == 0) return AuthResult.Fail("Vui lòng nhập nội dung tin nhắn.");
        if (text.Length > 2000) return AuthResult.Fail("Tin nhắn tối đa 2.000 ký tự.");
        var isCustomer = user.Role == Roles.Customer;
        if (!isCustomer && user.Role is not (Roles.Admin or Roles.Pharmacist))
            return AuthResult.Fail("Chỉ dược sĩ và quản trị viên được trả lời khách hàng.", 403);

        await _writeLock.Lock.WaitAsync();
        try
        {
            var messages = await LoadArrayAsync("live-chat");
            string customerId, customerName, doctorId;
            if (isCustomer)
            {
                customerId = user.Id; customerName = user.Name;
                var prev = messages.LastOrDefault(m => Str(m, "customerId") == user.Id);
                doctorId = !string.IsNullOrWhiteSpace(req.DoctorId) ? req.DoctorId.Trim() : prev != null ? Str(prev, "doctorId") : "";
            }
            else
            {
                customerId = req.CustomerId?.Trim() ?? "";
                var last = messages.LastOrDefault(m => Str(m, "customerId") == customerId);
                if (last == null) return AuthResult.Fail("Khách hàng này chưa có cuộc trò chuyện.", 404);
                customerName = Str(last, "customerName");
                doctorId = Str(last, "doctorId");
            }
            var now = VnTime.Now;
            var id = Math.Max(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), (long)messages.Select(m => Num(m, "id")).DefaultIfEmpty(0).Max() + 1);
            var message = new JsonObject
            {
                ["id"] = id, ["sender"] = isCustomer ? "customer" : "doctor", ["text"] = text, ["time"] = now.ToString("HH:mm"),
                ["date"] = now.ToString("dd/MM/yyyy"), ["customerId"] = customerId, ["customerName"] = customerName,
            };
            if (doctorId.Length > 0) message["doctorId"] = doctorId;
            if (!isCustomer) message["staffName"] = user.Name;
            messages.Add(message);
            await SaveAsync("live-chat", messages, user.Name);
            return AuthResult.Success(new { message = JsonNode.Parse(message.ToJsonString()) });
        }
        finally { _writeLock.Lock.Release(); }
    }

    // ───────────────────────── Bán hàng tại quầy (POS) ─────────────────────────

    /// <summary>Điểm thưởng: 1 điểm cho mỗi 10.000 VNĐ. Hạng theo tổng điểm.</summary>
    public static string LevelOf(double points) => points >= 5000 ? "Kim cương" : points >= 2500 ? "Vàng" : points >= 1000 ? "Bạc" : "Thành viên";

    public async Task<AuthResult> PosCheckoutAsync(UserAccount staff, PosCheckoutRequest req)
    {
        var items = Normalize(req.Items);
        if (items.Count == 0) return AuthResult.Fail("Vui lòng thêm sản phẩm vào đơn.");
        var payment = req.PaymentMethod is "Chuyển khoản" or "Thanh toán QR" ? req.PaymentMethod : "Tiền mặt";

        await _writeLock.Lock.WaitAsync();
        try
        {
            var products = await LoadArrayAsync("products");
            var stock = await LoadArrayAsync("inventory-stock");
            // Lô có thể vừa hết hạn trong lúc server đang chạy: tồn bán được và hạn dùng của sản phẩm tính lại theo lô trước khi kiểm tra
            DataMaintenance.ReconcileStock(products, stock);
            var (error, resolved) = Resolve(products, items, requireListed: false);
            if (error != null) return AuthResult.Fail(error, 409);

            var customers = await LoadArrayAsync("pos-customers");
            var customer = string.IsNullOrWhiteSpace(req.CustomerId) ? null : customers.FirstOrDefault(c => Str(c, "id") == req.CustomerId);
            var orders = await LoadArrayAsync("orders");
            var (promoError, promotions, code, codeDiscount) = await ApplyPromotionAsync(req.PromotionCode, resolved, PosCustomer(customer), orders);
            if (promoError != null) return promoError;
            // Tính tổng trước khi trừ kho để kiểm tra tiền khách đưa
            var preSubtotal = resolved.Sum(r => Num(r.Product, "price") * r.Line.Quantity);
            var preDiscount = resolved.Sum(r => Num(r.Product, "price") * r.Line.Quantity * Num(r.Product, "discount") / 100) + codeDiscount;
            var total = Math.Max(0, Math.Round(preSubtotal - preDiscount));
            if (payment == "Tiền mặt" && req.Paid < total) return AuthResult.Fail($"Tiền khách đưa chưa đủ. Cần {Money(total)}.");

            var notices = await LoadArrayAsync("notices");
            var (orderItems, subtotal, _) = TakeStock(resolved, stock, notices);

            var created = VnTime.Stamp(VnTime.Now);
            var id = NewOrderId(orders, VnTime.Now.ToString("yyMMdd") + "-");
            var earned = Math.Floor(total / 10000);
            var order = new JsonObject
            {
                ["id"] = id, ["invoiceId"] = "HD" + id[2..], ["customerId"] = customer != null ? Str(customer, "id") : "KL-WALKIN",
                ["customerName"] = customer != null ? Str(customer, "name") : "Khách lẻ", ["phone"] = customer != null ? Str(customer, "phone") : "—",
                ["address"] = "Mua trực tiếp tại Nhà thuốc PHARMASOFT", ["note"] = $"Bán tại quầy POS • {payment}", ["createdAt"] = created,
                ["items"] = orderItems, ["subtotal"] = subtotal, ["promotionCode"] = codeDiscount > 0 ? code : "", ["discount"] = Math.Round(preDiscount),
                ["shippingFee"] = 0, ["surcharge"] = 0, ["total"] = total, ["paymentMethod"] = payment, ["paymentStatus"] = "Đã thanh toán",
                ["orderStatus"] = "Hoàn tất", ["transactionId"] = "GD" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString()[^10..],
                ["employee"] = staff.Name, ["paid"] = payment == "Tiền mặt" ? req.Paid : total, ["change"] = payment == "Tiền mặt" ? req.Paid - total : 0,
                ["pointsEarned"] = customer != null ? earned : 0,
                // Nội dung chuyển khoản (mã tham chiếu trên mã QR tại quầy) để đối chiếu với sao kê ngân hàng
                ["transferNote"] = payment != "Tiền mặt" ? VietQr.CleanContent(req.Reference) : "",
                ["timeline"] = new JsonArray
                {
                    new JsonObject { ["time"] = created, ["label"] = $"Thanh toán thành công tại quầy ({payment})", ["actor"] = staff.Name },
                    new JsonObject { ["time"] = created, ["label"] = "Đã xuất hóa đơn và trừ tồn kho theo lô (FEFO)", ["actor"] = "Hệ thống PHARMASOFT" },
                },
            };
            orders.Insert(0, order);
            if (customer != null && earned > 0)
            {
                var points = Num(customer, "points") + earned;
                customer["points"] = points;
                customer["level"] = LevelOf(points);
            }

            await SaveAsync("products", products, staff.Name);
            await SaveAsync("inventory-stock", stock, staff.Name);
            await SaveAsync("orders", orders, staff.Name);
            await SaveAsync("notices", notices, staff.Name);
            if (customer != null && earned > 0) await SaveAsync("pos-customers", customers, staff.Name);
            if (promotions != null && codeDiscount > 0)
            {
                var promo = promotions.First(x => Str(x, "code").Equals(code, StringComparison.OrdinalIgnoreCase));
                promo!["used"] = Num(promo, "used") + 1;
                await SaveAsync("promotions", promotions, staff.Name);
            }
            return AuthResult.Success(new { message = "Thanh toán thành công.", order = JsonNode.Parse(order.ToJsonString()) });
        }
        finally { _writeLock.Lock.Release(); }
    }

    // ───────────────────────── Xử lý đơn online (nhân viên) ─────────────────────────

    /// <summary>Các bước xử lý đơn: trạng thái hiện tại → trạng thái mới, vai trò được phép.</summary>
    private static readonly Dictionary<string, (string[] From, string To, string Label, string[] Roles)> Actions = new()
    {
        ["approve-prescription"] = (new[] { "Chờ dược sĩ kiểm tra đơn" }, "Đã tiếp nhận", "Dược sĩ đã kiểm tra và duyệt đơn thuốc", new[] { Roles.Admin, Roles.Pharmacist }),
        ["ship"] = (new[] { "Đã tiếp nhận" }, "Đang giao hàng", "Đơn hàng đã được bàn giao cho đơn vị vận chuyển", new[] { Roles.Admin, Roles.Pharmacist }),
        ["complete"] = (new[] { "Đang giao hàng" }, "Hoàn tất", "Giao hàng thành công", new[] { Roles.Admin, Roles.Pharmacist }),
        ["confirm-payment"] = (Array.Empty<string>(), "", "Đã xác nhận nhận được thanh toán", new[] { Roles.Admin, Roles.Pharmacist }),
        ["confirm-refund"] = (Array.Empty<string>(), "", "Đã hoàn tiền cho khách hàng", new[] { Roles.Admin, Roles.Pharmacist }),
    };

    public async Task<AuthResult> UpdateOrderStatusAsync(UserAccount staff, string id, OrderStatusRequest req)
    {
        if (req.Action == null || !Actions.TryGetValue(req.Action, out var action)) return AuthResult.Fail("Thao tác không hợp lệ.");
        if (!action.Roles.Contains(staff.Role)) return AuthResult.Fail($"Vai trò {Roles.LabelOf(staff.Role)} không được thực hiện thao tác này.", 403);
        await _writeLock.Lock.WaitAsync();
        try
        {
            var orders = await LoadArrayAsync("orders");
            var order = orders.FirstOrDefault(o => Str(o, "id") == id);
            if (order == null) return AuthResult.Fail("Không tìm thấy đơn hàng.", 404);
            var status = Str(order, "orderStatus");
            var now = VnTime.Stamp(VnTime.Now);
            var timeline = order["timeline"] as JsonArray ?? new JsonArray();
            order["timeline"] = timeline;
            string customerMessage;
            if (req.Action == "confirm-payment")
            {
                if (status == "Đã hủy") return AuthResult.Fail("Đơn đã hủy.", 409);
                if (Str(order, "paymentStatus") == "Đã thanh toán") return AuthResult.Fail("Đơn đã được thanh toán.", 409);
                order["paymentStatus"] = "Đã thanh toán";
                customerMessage = "Nhà thuốc đã xác nhận thanh toán cho đơn hàng của bạn.";
            }
            else if (req.Action == "confirm-refund")
            {
                if (Str(order, "paymentStatus") != "Chờ hoàn tiền") return AuthResult.Fail("Đơn không ở trạng thái chờ hoàn tiền.", 409);
                order["paymentStatus"] = "Đã hoàn tiền";
                customerMessage = $"Nhà thuốc đã hoàn {Money(Num(order, "total"))} cho đơn hàng đã hủy của bạn.";
            }
            else
            {
                if (!action.From.Contains(status)) return AuthResult.Fail($"Đơn đang ở trạng thái \"{status}\", không thể thực hiện thao tác này.", 409);
                // Đơn chuyển khoản phải nhận được tiền rồi mới giao hàng
                if (req.Action is "ship" or "complete" && Str(order, "paymentMethod") == "Chuyển khoản" && Str(order, "paymentStatus") != "Đã thanh toán")
                    return AuthResult.Fail("Đơn chuyển khoản chưa nhận được tiền. Hãy xác nhận thanh toán trước khi giao hàng.", 409);
                order["orderStatus"] = action.To;
                // Giao COD thành công = đã thu tiền
                if (req.Action == "complete" && Str(order, "paymentMethod") == "COD") order["paymentStatus"] = "Đã thanh toán";
                customerMessage = action.To switch { "Đang giao hàng" => "Đơn hàng của bạn đang được giao.", "Hoàn tất" => "Đơn hàng đã giao thành công. Cảm ơn bạn!", _ => "Đơn thuốc của bạn đã được dược sĩ duyệt." };
            }
            timeline.Add(new JsonObject { ["time"] = now, ["label"] = action.Label + (string.IsNullOrWhiteSpace(req.Note) ? "" : $": {req.Note.Trim()}"), ["actor"] = staff.Name });

            var notices = await LoadArrayAsync("notices");
            if (Str(order, "customerId") is { Length: > 0 } cid && !cid.StartsWith("KL"))
                AddNotice(notices, Str(order, "orderStatus") == "Đang giao hàng" ? "Đơn hàng đang giao" : "Đơn hàng được xác nhận", $"Đơn {id}: {Str(order, "orderStatus")}",
                    customerMessage, "invoice", "green", id, customerMessage, cid);
            await SaveAsync("orders", orders, staff.Name);
            await SaveAsync("notices", notices, staff.Name);
            return AuthResult.Success(new { message = action.Label + ".", order = JsonNode.Parse(order.ToJsonString()) });
        }
        finally { _writeLock.Lock.Release(); }
    }

    // ───────────────────────── Thông báo: đánh dấu đã đọc ─────────────────────────

    public async Task<AuthResult> MarkNoticesReadAsync(UserAccount user, List<double>? ids)
    {
        await _writeLock.Lock.WaitAsync();
        try
        {
            var notices = await LoadArrayAsync("notices");
            var changed = 0;
            foreach (var n in notices)
            {
                var visible = user.Role == Roles.Customer ? Str(n, "customerId") == user.Id || Str(n, "audience") == "all" : true;
                if (!visible || Bool(n, "read") || (ids is { Count: > 0 } && !ids.Contains(Num(n, "id")))) continue;
                n!["read"] = true; changed++;
            }
            if (changed > 0) await SaveAsync("notices", notices, user.Name);
            return AuthResult.Success(new { changed });
        }
        finally { _writeLock.Lock.Release(); }
    }
}
