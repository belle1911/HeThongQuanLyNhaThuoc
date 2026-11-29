using System.Text.Json.Nodes;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

public record ReturnCreateRequest(string? InvoiceId, string? ProductId, int Quantity, string? Reason);
public record ReturnDecisionRequest(string? Note);

/// <summary>
/// Trả hàng (xử lý hoàn toàn trên server):
/// - Chỉ trả được hóa đơn đã thanh toán và đơn đã hoàn tất (đơn online đang giao thì chưa trả được).
/// - Không trả quá số đã mua (tính cả phiếu đang chờ duyệt).
/// - Tiền hoàn = giá đã trừ giảm giá sản phẩm và đã chia đều phần giảm của mã khuyến mãi; tổng hoàn không vượt số tiền hàng khách đã trả.
/// - Duyệt phiếu: nhập lại đúng các lô đã bán (FEFO ngược), đồng bộ lại tồn sản phẩm, trừ điểm thành viên đã cộng, cập nhật trạng thái thanh toán.
/// </summary>
public partial class ShopService
{
    private static readonly string[] Returnable = { "Đã thanh toán", "Hoàn tiền một phần" };

    /// <summary>Một dòng hàng có thể trả: lấy từ đơn hàng (orders) hoặc hóa đơn cũ (invoices).</summary>
    private sealed record SaleLine(string ProductId, string Name, string Unit, int Quantity, double UnitRefund, JsonNode? Item);

    private sealed record Sale(string InvoiceId, string Customer, string Phone, JsonNode? Order, JsonNode? LegacyInvoice, List<SaleLine> Lines, double RefundCap)
    {
        public string PaymentStatus => Order != null ? Str(Order, "paymentStatus") : Str(LegacyInvoice, "status");
    }

    private static Sale? FindSale(JsonArray orders, JsonArray invoices, string invoiceId)
    {
        if (orders.FirstOrDefault(o => Str(o, "invoiceId") == invoiceId) is { } order)
        {
            var items = (order["items"] as JsonArray ?? new JsonArray()).ToList();
            // Phần giảm của mã khuyến mãi = tổng giảm của đơn - phần giảm giá sản phẩm; chia đều theo giá trị từng dòng
            var lineNet = items.Sum(i => Num(i, "lineTotal"));
            var productDiscount = items.Sum(i => Num(i, "unitPrice") * Num(i, "quantity") - Num(i, "lineTotal"));
            var codeDiscount = Math.Max(0, Num(order, "discount") - productDiscount);
            var factor = lineNet > 0 ? Math.Max(0, lineNet - codeDiscount) / lineNet : 1;
            var lines = items.Select(i => new SaleLine(Str(i, "productId"), Str(i, "name"), Str(i, "unit"), (int)Num(i, "quantity"),
                Num(i, "quantity") > 0 ? Num(i, "lineTotal") / Num(i, "quantity") * factor : 0, i)).ToList();
            return new Sale(invoiceId, Str(order, "customerName"), Str(order, "phone"), order, null, lines, Math.Max(0, Num(order, "total") - Num(order, "shippingFee") - Num(order, "surcharge")));
        }
        if (invoices.FirstOrDefault(i => Str(i, "id") == invoiceId) is { } invoice)
        {
            var lines = (invoice["items"] as JsonArray ?? new JsonArray()).Select(i => new SaleLine(Str(i, "id"), Str(i, "name"), Str(i, "unit"), (int)Num(i, "quantity"),
                Num(i, "price") * (1 - Num(i, "discount") / 100), i)).ToList();
            return new Sale(invoiceId, Str(invoice, "customer"), Str(invoice, "phone"), null, invoice, lines, lines.Sum(l => l.UnitRefund * l.Quantity));
        }
        return null;
    }

    private static bool SameLine(JsonNode? ret, SaleLine line) =>
        Str(ret, "productId") is { Length: > 0 } pid ? pid == line.ProductId : Str(ret, "medicine").Trim().Equals(line.Name.Trim(), StringComparison.OrdinalIgnoreCase);

    /// <summary>Số đã trả (phiếu đã duyệt) hoặc đang chờ duyệt của một dòng hàng.</summary>
    private static int ReturnedQuantity(JsonArray returns, string invoiceId, SaleLine line, string? exceptId = null, bool approvedOnly = false) =>
        (int)returns.Where(r => Str(r, "invoiceId") == invoiceId && Str(r, "id") != exceptId && SameLine(r, line)
                && (approvedOnly ? Str(r, "status") == "Đã duyệt" : Str(r, "status") != "Đã từ chối"))
            .Sum(r => Num(r, "quantity"));

    private static string? CheckReturnable(Sale sale)
    {
        if (sale.Order != null && Str(sale.Order, "orderStatus") != "Hoàn tất")
            return $"Đơn đang ở trạng thái \"{Str(sale.Order, "orderStatus")}\". Chỉ trả hàng cho đơn đã hoàn tất (đã giao / đã bán tại quầy).";
        if (!Returnable.Contains(sale.PaymentStatus))
            return $"Hóa đơn đang ở trạng thái \"{sale.PaymentStatus}\", không thể trả hàng.";
        return null;
    }

    private static string NextReturnId(JsonArray returns)
    {
        var prefix = $"TH-{VnTime.Now:yyMMdd}-";
        var next = returns.Select(r => Str(r, "id")).Where(id => id.StartsWith(prefix))
            .Select(id => int.TryParse(id[prefix.Length..], out var n) ? n : 0).DefaultIfEmpty(0).Max() + 1;
        return prefix + next.ToString("D4");
    }

    public async Task<AuthResult> CreateReturnAsync(UserAccount staff, ReturnCreateRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.InvoiceId) || string.IsNullOrWhiteSpace(req.ProductId)) return AuthResult.Fail("Vui lòng chọn hóa đơn và thuốc cần trả.");
        if (req.Quantity < 1) return AuthResult.Fail("Số lượng trả phải là số nguyên lớn hơn 0.");
        if (string.IsNullOrWhiteSpace(req.Reason)) return AuthResult.Fail("Vui lòng nhập lý do trả hàng.");
        await _writeLock.Lock.WaitAsync();
        try
        {
            var sale = FindSale(await LoadArrayAsync("orders"), await LoadArrayAsync("invoices"), req.InvoiceId.Trim());
            if (sale == null) return AuthResult.Fail("Không tìm thấy hóa đơn.", 404);
            if (CheckReturnable(sale) is { } error) return AuthResult.Fail(error, 409);
            var line = sale.Lines.FirstOrDefault(l => l.ProductId == req.ProductId);
            if (line == null) return AuthResult.Fail("Hóa đơn không có thuốc này.", 404);
            var returns = await LoadArrayAsync("returns");
            var remaining = line.Quantity - Math.Max(ReturnedQuantity(returns, sale.InvoiceId, line), (int)Num(line.Item, "returned"));
            if (req.Quantity > remaining)
                return AuthResult.Fail(remaining > 0 ? $"Chỉ có thể trả tối đa {remaining} {line.Unit}." : $"{line.Name} đã được trả hết hoặc đang chờ duyệt trả.", 409);

            var refunded = returns.Where(r => Str(r, "invoiceId") == sale.InvoiceId && Str(r, "status") != "Đã từ chối").Sum(r => Num(r, "refund"));
            var refund = Math.Round(Math.Min(line.UnitRefund * req.Quantity, Math.Max(0, sale.RefundCap - refunded)));
            var now = VnTime.Now;
            var record = new JsonObject
            {
                ["id"] = NextReturnId(returns), ["invoiceId"] = sale.InvoiceId, ["productId"] = line.ProductId, ["date"] = now.ToString("dd/MM/yyyy"),
                ["customer"] = sale.Customer, ["employee"] = staff.Name, ["medicine"] = line.Name, ["quantity"] = req.Quantity,
                ["reason"] = req.Reason.Trim(), ["refund"] = refund, ["status"] = "Chờ duyệt",
            };
            returns.Insert(0, record);
            await SaveAsync("returns", returns, staff.Name);
            return AuthResult.Success(new { message = $"Đã tạo phiếu trả hàng {Str(record, "id")} chờ duyệt, dự kiến hoàn {Money(refund)}.", record = JsonNode.Parse(record.ToJsonString()) });
        }
        finally { _writeLock.Lock.Release(); }
    }

    public async Task<AuthResult> RejectReturnAsync(UserAccount staff, string id, ReturnDecisionRequest req)
    {
        await _writeLock.Lock.WaitAsync();
        try
        {
            var returns = await LoadArrayAsync("returns");
            var record = returns.FirstOrDefault(r => Str(r, "id") == id);
            if (record == null) return AuthResult.Fail("Không tìm thấy phiếu trả hàng.", 404);
            if (Str(record, "status") != "Chờ duyệt") return AuthResult.Fail($"Phiếu đang ở trạng thái \"{Str(record, "status")}\".", 409);
            record["status"] = "Đã từ chối";
            record["decidedBy"] = staff.Name;
            record["decidedAt"] = VnTime.Stamp(VnTime.Now);
            if (!string.IsNullOrWhiteSpace(req.Note)) record["decisionNote"] = req.Note.Trim();
            await SaveAsync("returns", returns, staff.Name);
            return AuthResult.Success(new { message = "Đã từ chối yêu cầu trả hàng." });
        }
        finally { _writeLock.Lock.Release(); }
    }

    public async Task<AuthResult> ApproveReturnAsync(UserAccount staff, string id)
    {
        await _writeLock.Lock.WaitAsync();
        try
        {
            var returns = await LoadArrayAsync("returns");
            var record = returns.FirstOrDefault(r => Str(r, "id") == id);
            if (record == null) return AuthResult.Fail("Không tìm thấy phiếu trả hàng.", 404);
            if (Str(record, "status") != "Chờ duyệt") return AuthResult.Fail($"Phiếu đang ở trạng thái \"{Str(record, "status")}\".", 409);

            var orders = await LoadArrayAsync("orders");
            var invoices = await LoadArrayAsync("invoices");
            var sale = FindSale(orders, invoices, Str(record, "invoiceId"));
            if (sale == null) return AuthResult.Fail("Không tìm thấy hóa đơn của phiếu trả hàng.", 404);
            if (CheckReturnable(sale) is { } error) return AuthResult.Fail(error, 409);
            var line = sale.Lines.FirstOrDefault(l => SameLine(record, l));
            if (line == null) return AuthResult.Fail("Hóa đơn không còn thuốc này.", 404);
            var quantity = (int)Num(record, "quantity");
            if (ReturnedQuantity(returns, sale.InvoiceId, line, exceptId: id, approvedOnly: true) + quantity > line.Quantity)
                return AuthResult.Fail("Số lượng trả vượt quá số đã mua.", 409);
            var refund = Num(record, "refund");

            // 1. Nhập lại kho: trả vào đúng các lô đã bán (lô bán sau cùng nhận lại trước), rồi đồng bộ tồn sản phẩm theo lô
            var products = await LoadArrayAsync("products");
            var stock = await LoadArrayAsync("inventory-stock");
            RestockReturned(stock, products, line, quantity);
            DataMaintenance.ReconcileStock(products, stock);

            // 2. Trừ điểm thành viên đã cộng cho phần hàng bị trả (1 điểm / 10.000 VNĐ, không vượt số điểm đã cộng)
            double pointsDeducted = 0;
            var customers = await LoadArrayAsync("pos-customers");
            if (sale.Order != null && Num(sale.Order, "pointsEarned") > 0)
            {
                var customer = customers.FirstOrDefault(c => Str(c, "id") == Str(sale.Order, "customerId"));
                if (customer != null)
                {
                    // Tính theo tổng tiền đã hoàn của cả hóa đơn để trả hết hàng thì trừ đúng hết số điểm đã cộng (không lệch do làm tròn từng lần)
                    var earned = Num(sale.Order, "pointsEarned");
                    var totalRefunded = returns.Where(r => Str(r, "invoiceId") == sale.InvoiceId && Str(r, "status") == "Đã duyệt" && Str(r, "id") != id).Sum(r => Num(r, "refund")) + refund;
                    var target = totalRefunded >= sale.RefundCap ? earned : Math.Min(earned, Math.Floor(totalRefunded / 10000));
                    pointsDeducted = Math.Max(0, target - Num(sale.Order, "pointsReverted"));
                    var points = Math.Max(0, Num(customer, "points") - pointsDeducted);
                    customer["points"] = points;
                    customer["level"] = LevelOf(points);
                    sale.Order["pointsReverted"] = Num(sale.Order, "pointsReverted") + pointsDeducted;
                }
            }

            // 3. Phiếu đã duyệt; hóa đơn hoàn tiền toàn bộ hay một phần
            var now = VnTime.Stamp(VnTime.Now);
            record["status"] = "Đã duyệt";
            record["decidedBy"] = staff.Name;
            record["decidedAt"] = now;
            record["pointsDeducted"] = pointsDeducted;
            var fullyReturned = sale.Lines.All(l => Math.Max(ReturnedQuantity(returns, sale.InvoiceId, l, approvedOnly: true), (int)Num(l.Item, "returned")) >= l.Quantity);
            var status = fullyReturned ? "Đã hoàn tiền" : "Hoàn tiền một phần";
            var notices = await LoadArrayAsync("notices");
            if (sale.Order != null)
            {
                sale.Order["paymentStatus"] = status;
                var timeline = sale.Order["timeline"] as JsonArray ?? new JsonArray();
                sale.Order["timeline"] = timeline;
                timeline.Add(new JsonObject { ["time"] = now, ["label"] = $"Trả {quantity} {line.Unit} {line.Name}, hoàn {Money(refund)}", ["actor"] = staff.Name });
                if (Str(sale.Order, "customerId") is { Length: > 0 } cid && !cid.StartsWith("KL"))
                    AddNotice(notices, "Hoàn tiền", $"Đơn {Str(sale.Order, "id")}: đã duyệt trả hàng", $"Hoàn {Money(refund)} cho {quantity} {line.Unit} {line.Name}.",
                        "invoice", "green", Str(sale.Order, "id"), "Nhà thuốc đã duyệt yêu cầu trả hàng và hoàn tiền cho bạn.", cid);
            }
            else sale.LegacyInvoice!["status"] = status;

            await SaveAsync("products", products, staff.Name);
            await SaveAsync("inventory-stock", stock, staff.Name);
            await SaveAsync("returns", returns, staff.Name);
            if (sale.Order != null) await SaveAsync("orders", orders, staff.Name); else await SaveAsync("invoices", invoices, staff.Name);
            if (pointsDeducted > 0) await SaveAsync("pos-customers", customers, staff.Name);
            await SaveAsync("notices", notices, staff.Name);
            return AuthResult.Success(new
            {
                message = $"Đã duyệt trả hàng, hoàn {Money(refund)} và nhập lại tồn kho" + (pointsDeducted > 0 ? $", trừ {pointsDeducted:N0} điểm thành viên." : "."),
                record = JsonNode.Parse(record.ToJsonString()),
            });
        }
        finally { _writeLock.Lock.Release(); }
    }

    /// <summary>
    /// Nhập lại hàng trả vào kho. Đơn mới có danh sách lô đã trừ: trả vào các lô đó (lô bán sau cùng nhận trước, không vượt số đã bán từ lô).
    /// Phần còn lại (hóa đơn cũ không có lô, hoặc lô đã bị xóa) vào lô còn hạn xa nhất của thuốc, nếu không có thì tạo lô hàng trả.
    /// </summary>
    private static void RestockReturned(JsonArray stock, JsonArray products, SaleLine line, int quantity)
    {
        var remaining = quantity;
        foreach (var alloc in (line.Item?["lots"] as JsonArray ?? new JsonArray()).Reverse().OfType<JsonObject>())
        {
            if (remaining <= 0) break;
            var lot = stock.FirstOrDefault(l => Str(l, "batch") == Str(alloc, "batch") && Str(l, "warehouse") == Str(alloc, "warehouse"));
            var room = (int)(Num(alloc, "quantity") - Num(alloc, "returned"));
            if (lot == null || room <= 0) continue;
            var take = Math.Min(room, remaining);
            SetLotQuantity(lot, Num(lot, "quantity") + take);
            alloc["returned"] = Num(alloc, "returned") + take;
            remaining -= take;
        }
        if (remaining <= 0) return;
        var target = stock.Where(l => Str(l, "id") == line.ProductId && !IsExpired(Str(l, "expiry")))
            .OrderByDescending(l => VnTime.ParseVnDate(Str(l, "expiry")) ?? DateTime.MaxValue).FirstOrDefault();
        if (target != null) { SetLotQuantity(target, Num(target, "quantity") + remaining); return; }
        var product = products.FirstOrDefault(p => Str(p, "id") == line.ProductId);
        var lotNew = new JsonObject
        {
            ["id"] = line.ProductId, ["name"] = line.Name, ["batch"] = $"TRA-{line.ProductId}", ["warehouse"] = "Kho trung tâm", ["quantity"] = 0,
            ["minimum"] = Num(product, "minimum"), ["expiry"] = Str(product, "expiry"), ["price"] = Num(product, "purchase"), ["status"] = "",
        };
        SetLotQuantity(lotNew, remaining);
        stock.Add(lotNew);
    }
}
