using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

/// <summary>Giao dịch ngân hàng do SePay gửi về (webhook) khi tài khoản nhận / chuyển tiền.</summary>
public record BankTransfer(string Id, string Gateway, string AccountNumber, string Content, string TransferType, double Amount, string ReferenceCode, string TransactionDate);

/// <summary>
/// Tự xác nhận thanh toán chuyển khoản:
/// - Mỗi giao dịch tiền vào được lưu vào collection "bank-transactions" (bỏ qua giao dịch trùng do webhook gửi lại).
/// - Nội dung chuyển khoản chứa mã đơn online (DH...) và số tiền đủ → đơn chuyển "Đã thanh toán", báo khách và nhân viên.
/// - Nội dung chứa mã tham chiếu tại quầy (PS...) → màn hình bán hàng thấy tiền đã về và tự hoàn tất thanh toán.
/// </summary>
public partial class ShopService
{
    private static readonly Regex PosReference = new(@"PS\d{12}", RegexOptions.Compiled);
    private static string Alnum(string? s) => new string((s ?? "").ToUpperInvariant().Where(char.IsAsciiLetterOrDigit).ToArray());

    public async Task<object> ReceiveBankTransferAsync(BankTransfer tx, string receivingAccount)
    {
        await _writeLock.Lock.WaitAsync();
        try
        {
            var log = await LoadArrayAsync("bank-transactions");
            if (tx.Id.Length > 0 && log.Any(t => Str(t, "id") == tx.Id)) return new { success = true, duplicate = true };
            var record = new JsonObject
            {
                ["id"] = tx.Id.Length > 0 ? tx.Id : $"BT{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}", ["gateway"] = tx.Gateway, ["accountNumber"] = tx.AccountNumber,
                ["content"] = tx.Content, ["transferType"] = tx.TransferType, ["amount"] = tx.Amount, ["referenceCode"] = tx.ReferenceCode,
                ["transactionDate"] = tx.TransactionDate, ["receivedAt"] = VnTime.Stamp(VnTime.Now), ["matchedOrder"] = "", ["matchedReference"] = "", ["result"] = "",
            };
            log.Insert(0, record);

            var content = Alnum(tx.Content);
            if (!tx.TransferType.Equals("in", StringComparison.OrdinalIgnoreCase)) record["result"] = "Tiền ra, bỏ qua";
            else if (VietQr.Digits(tx.AccountNumber).Length > 0 && VietQr.Digits(receivingAccount).Length > 0 && VietQr.Digits(tx.AccountNumber) != VietQr.Digits(receivingAccount))
                record["result"] = "Không phải tài khoản nhận tiền của nhà thuốc";
            else if (PosReference.Match(content) is { Success: true } pos)
            {
                record["matchedReference"] = pos.Value;
                record["result"] = "Thanh toán tại quầy";
            }
            else
            {
                var orders = await LoadArrayAsync("orders");
                var order = orders.Where(o => Str(o, "paymentMethod") == "Chuyển khoản" && Alnum(Str(o, "id")).Length >= 6 && content.Contains(Alnum(Str(o, "id"))))
                    .OrderByDescending(o => Alnum(Str(o, "id")).Length).FirstOrDefault();
                if (order == null) record["result"] = "Không tìm thấy đơn theo nội dung chuyển khoản";
                else
                {
                    var id = Str(order, "id");
                    record["matchedOrder"] = id;
                    var total = Num(order, "total");
                    var notices = await LoadArrayAsync("notices");
                    var timeline = order["timeline"] as JsonArray ?? new JsonArray();
                    order["timeline"] = timeline;
                    var now = VnTime.Stamp(VnTime.Now);
                    if (Str(order, "paymentStatus") == "Đã thanh toán")
                        record["result"] = "Đơn đã thanh toán trước đó (có thể chuyển trùng)";
                    else if (tx.Amount < total)
                    {
                        record["result"] = $"Thiếu tiền: nhận {Money(tx.Amount)}, đơn {Money(total)}";
                        AddNotice(notices, "Thanh toán", $"Đơn {id} chuyển khoản thiếu tiền", $"Nhận {Money(tx.Amount)} / cần {Money(total)}.", "invoice", "amber", id,
                            "Vui lòng liên hệ khách hàng để bổ sung hoặc hoàn lại tiền.");
                    }
                    else if (Str(order, "orderStatus") == "Đã hủy")
                    {
                        order["paymentStatus"] = "Chờ hoàn tiền";
                        record["result"] = "Nhận tiền cho đơn đã hủy, chờ hoàn tiền";
                        timeline.Add(new JsonObject { ["time"] = now, ["label"] = $"Nhận {Money(tx.Amount)} sau khi đơn đã hủy, chờ hoàn tiền", ["actor"] = $"Ngân hàng ({tx.Gateway})" });
                        AddNotice(notices, "Thanh toán", $"Đơn đã hủy {id} vừa nhận {Money(tx.Amount)}", "Cần hoàn tiền cho khách.", "invoice", "red", id, "Khách chuyển khoản sau khi đơn đã hủy.");
                    }
                    else
                    {
                        order["paymentStatus"] = "Đã thanh toán";
                        order["transactionId"] = tx.ReferenceCode.Length > 0 ? tx.ReferenceCode : Str(order, "transactionId");
                        record["result"] = "Đã tự xác nhận thanh toán";
                        timeline.Add(new JsonObject { ["time"] = now, ["label"] = $"Tự động xác nhận chuyển khoản {Money(tx.Amount)} (mã GD {tx.ReferenceCode})", ["actor"] = $"Ngân hàng ({tx.Gateway})" });
                        AddNotice(notices, "Thanh toán", $"Đơn {id} đã nhận chuyển khoản", $"{Money(tx.Amount)} • {Str(order, "customerName")}", "invoice", "green", id,
                            "Hệ thống đã tự xác nhận thanh toán. Vui lòng chuẩn bị giao hàng.");
                        if (Str(order, "customerId") is { Length: > 0 } cid && !cid.StartsWith("KL"))
                            AddNotice(notices, "Thanh toán", $"Đơn {id}: thanh toán thành công", $"Nhà thuốc đã nhận {Money(tx.Amount)}.", "invoice", "green", id,
                                "Thanh toán của bạn đã được xác nhận tự động. Đơn hàng sẽ sớm được giao.", cid);
                    }
                    await SaveAsync("orders", orders, "Ngân hàng (SePay)");
                    await SaveAsync("notices", notices, "Ngân hàng (SePay)");
                }
            }
            await SaveAsync("bank-transactions", log, "Ngân hàng (SePay)");
            return new { success = true, result = Str(record, "result"), order = Str(record, "matchedOrder"), reference = Str(record, "matchedReference") };
        }
        finally { _writeLock.Lock.Release(); }
    }

    /// <summary>Tại quầy: đã nhận được tiền cho mã tham chiếu chưa (tổng các giao dịch tiền vào có mã đó).</summary>
    public async Task<object> PosTransferStatusAsync(string reference, double amount)
    {
        var refNorm = Alnum(reference);
        var received = (await LoadArrayAsync("bank-transactions"))
            .Where(t => Str(t, "matchedReference") == refNorm).Sum(t => Num(t, "amount"));
        return new { reference = refNorm, received, enough = refNorm.Length > 0 && amount > 0 && received >= amount };
    }
}
