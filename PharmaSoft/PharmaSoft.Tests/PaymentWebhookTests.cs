using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Shop;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Kiểm tra tự xác nhận chuyển khoản qua webhook ngân hàng (SePay). Dùng số tài khoản thử, không phải tài khoản thật.</summary>
public class PaymentWebhookTests : IAsyncLifetime
{
    private const string Account = "0123456789";
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "pharmasoft-pay-" + Guid.NewGuid().ToString("N"));
    private JsonFileStore _store = null!;
    private ShopService _shop = null!;
    private static readonly UserAccount Pharmacist = new() { Id = "TK003", Username = "duocsi01", Name = "Lê Hoàng Nam", Role = Roles.Pharmacist };
    private static readonly UserAccount Customer = new() { Id = "KH008642", Username = "customer01", Name = "Nguyễn Thị Hồng", Role = Roles.Customer, Phone = "0903 182 456" };

    private static string SeedDir([System.Runtime.CompilerServices.CallerFilePath] string thisFile = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(thisFile)!, "..", "PharmaSoft.Web", "Seed"));

    public async Task InitializeAsync()
    {
        Directory.CreateDirectory(_dir);
        _store = new JsonFileStore(_dir);
        await _store.InitAsync();
        await Seeder.RunAsync(_store, SeedDir(), NullLogger.Instance);
        await DataMaintenance.RunAsync(_store, NullLogger.Instance);
        _shop = new ShopService(_store, new DataWriteLock());
    }

    public Task DisposeAsync() { try { Directory.Delete(_dir, true); } catch { } return Task.CompletedTask; }

    private static JsonNode Data(AuthResult r) => JsonNode.Parse(JsonSerializer.Serialize(r.Data))!;
    private async Task<JsonNode> Order(string id) => JsonNode.Parse((await _store.GetAsync("orders"))!)!.AsArray().First(o => ShopService.Str(o, "id") == id)!;
    private static string Result(object r) => JsonNode.Parse(JsonSerializer.Serialize(r))!["result"]!.ToString();

    private async Task<JsonNode> PlaceTransferOrder()
    {
        var placed = await _shop.PlaceOrderAsync(Customer, new PlaceOrderRequest(new() { new("MED-0003", 1) }, "Nguyễn Thị Hồng", "0903 182 456", "12 Lê Lợi", null, "Chuyển khoản", null, false));
        Assert.True(placed.Ok, placed.Error);
        return Data(placed)["order"]!;
    }

    private static BankTransfer Tx(string id, string content, double amount, string account = Account, string type = "in") =>
        new(id, "MBBank", account, content, type, amount, "FT" + id, "2026-11-30 10:00:00");

    [Fact]
    public async Task TransferWithOrderId_AutoConfirms_AndNotifiesCustomer()
    {
        var order = await PlaceTransferOrder();
        var id = ShopService.Str(order, "id");
        Assert.Equal("Chờ xác nhận", ShopService.Str(order, "paymentStatus"));
        // Ngân hàng thường thêm chữ vào nội dung: vẫn nhận ra mã đơn
        var r = await _shop.ReceiveBankTransferAsync(Tx("1001", $"MBVCB.123.{id} chuyen tien", ShopService.Num(order, "total")), Account);
        Assert.Equal("Đã tự xác nhận thanh toán", Result(r));
        var saved = await Order(id);
        Assert.Equal("Đã thanh toán", ShopService.Str(saved, "paymentStatus"));
        Assert.Equal("FT1001", ShopService.Str(saved, "transactionId"));
        var notices = JsonNode.Parse((await _store.GetAsync("notices"))!)!.AsArray();
        Assert.Contains(notices, n => ShopService.Str(n, "customerId") == Customer.Id && ShopService.Str(n, "record") == id);
    }

    [Fact]
    public async Task DuplicateWebhook_IsIgnored()
    {
        var order = await PlaceTransferOrder();
        var tx = Tx("2002", ShopService.Str(order, "id"), ShopService.Num(order, "total"));
        await _shop.ReceiveBankTransferAsync(tx, Account);
        var again = JsonNode.Parse(JsonSerializer.Serialize(await _shop.ReceiveBankTransferAsync(tx, Account)))!;
        Assert.True((bool)again["duplicate"]!);
        Assert.Single(JsonNode.Parse((await _store.GetAsync("bank-transactions"))!)!.AsArray(), t => ShopService.Str(t, "id") == "2002");
    }

    [Fact]
    public async Task NotEnoughMoney_OrWrongAccount_OrMoneyOut_DoesNotConfirm()
    {
        var order = await PlaceTransferOrder();
        var id = ShopService.Str(order, "id");
        var total = ShopService.Num(order, "total");
        Assert.StartsWith("Thiếu tiền", Result(await _shop.ReceiveBankTransferAsync(Tx("3001", id, total - 1000), Account)));
        Assert.Contains("Không phải tài khoản", Result(await _shop.ReceiveBankTransferAsync(Tx("3002", id, total, account: "9999999999"), Account)));
        Assert.Contains("Tiền ra", Result(await _shop.ReceiveBankTransferAsync(Tx("3003", id, total, type: "out"), Account)));
        Assert.Equal("Chờ xác nhận", ShopService.Str(await Order(id), "paymentStatus"));
    }

    [Fact]
    public async Task UnpaidTransferOrder_CannotShip_UntilMoneyArrives()
    {
        var order = await PlaceTransferOrder();
        var id = ShopService.Str(order, "id");
        var ship = await _shop.UpdateOrderStatusAsync(Pharmacist, id, new OrderStatusRequest("ship", null));
        Assert.False(ship.Ok);
        Assert.Contains("chưa nhận được tiền", ship.Error);
        await _shop.ReceiveBankTransferAsync(Tx("4001", id, ShopService.Num(order, "total")), Account);
        Assert.True((await _shop.UpdateOrderStatusAsync(Pharmacist, id, new OrderStatusRequest("ship", null))).Ok);
    }

    [Fact]
    public async Task MoneyForCancelledOrder_WaitsForRefund()
    {
        var order = await PlaceTransferOrder();
        var id = ShopService.Str(order, "id");
        Assert.True((await _shop.CancelOrderAsync(Customer, id, "Đổi ý")).Ok);
        Assert.Contains("đơn đã hủy", Result(await _shop.ReceiveBankTransferAsync(Tx("5001", id, ShopService.Num(order, "total")), Account)));
        Assert.Equal("Chờ hoàn tiền", ShopService.Str(await Order(id), "paymentStatus"));
    }

    [Fact]
    public async Task PosReference_ReportsReceivedAmount()
    {
        const string reference = "PS261130101530";
        var before = JsonNode.Parse(JsonSerializer.Serialize(await _shop.PosTransferStatusAsync(reference, 126000)))!;
        Assert.False((bool)before["enough"]!);
        await _shop.ReceiveBankTransferAsync(Tx("6001", $"{reference} thanh toan", 126000), Account);
        var after = JsonNode.Parse(JsonSerializer.Serialize(await _shop.PosTransferStatusAsync(reference, 126000)))!;
        Assert.True((bool)after["enough"]!);
    }
}
