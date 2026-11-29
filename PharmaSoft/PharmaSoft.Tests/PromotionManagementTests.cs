using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Shop;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Kiểm tra tạo / sửa / bật tắt / xóa khuyến mãi qua ShopService trên dữ liệu mẫu (kho JSON tạm).</summary>
public class PromotionManagementTests : IAsyncLifetime
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "pharmasoft-promo-" + Guid.NewGuid().ToString("N"));
    private JsonFileStore _store = null!;
    private ShopService _shop = null!;
    private static readonly UserAccount Admin = new() { Id = "TK001", Username = "admin", Name = "Nguyễn Minh Tuấn", Role = Roles.Admin };

    private static string SeedDir([System.Runtime.CompilerServices.CallerFilePath] string thisFile = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(thisFile)!, "..", "PharmaSoft.Web", "Seed"));

    public async Task InitializeAsync()
    {
        Directory.CreateDirectory(_dir);
        _store = new JsonFileStore(_dir);
        await _store.InitAsync();
        await Seeder.RunAsync(_store, SeedDir(), NullLogger.Instance);
        _shop = new ShopService(_store, new DataWriteLock());
    }

    public Task DisposeAsync() { try { Directory.Delete(_dir, true); } catch { } return Task.CompletedTask; }

    private async Task<JsonNode?> Promo(string code) =>
        JsonNode.Parse((await _store.GetAsync("promotions"))!)!.AsArray().FirstOrDefault(p => ShopService.Str(p, "code") == code);

    private static JsonObject New(string code, Action<JsonObject>? change = null)
    {
        var p = new JsonObject
        {
            ["code"] = code, ["name"] = "Chương trình thử", ["start"] = "01/01/2026", ["end"] = "31/12/2027", ["type"] = "Theo phần trăm",
            ["value"] = 10, ["minimum"] = 0, ["maximum"] = 0, ["applies"] = "Toàn bộ đơn hàng", ["limit"] = 100, ["perCustomer"] = 0, ["status"] = "Đang hoạt động",
        };
        change?.Invoke(p);
        return p;
    }

    private Task<AuthResult> Save(JsonObject p, string? original = null) => _shop.SavePromotionAsync(Admin, new PromotionSaveRequest(original, p));

    [Fact]
    public async Task Create_ValidPromotion_UsedStartsAtZero()
    {
        var r = await Save(New("moi10", p => p["used"] = 999));
        Assert.True(r.Ok, r.Error);
        var saved = await Promo("MOI10");                              // mã chuẩn hóa chữ in hoa
        Assert.NotNull(saved);
        Assert.Equal(0, ShopService.Num(saved, "used"));                // không nhận số lượt gửi lên
    }

    [Theory]
    [InlineData("start", "31/02/2027", "không tồn tại")]
    [InlineData("end", "2027-12-31", "DD/MM/YYYY")]
    [InlineData("applies", "Danh mục Không có", "không tồn tại")]
    public async Task Create_InvalidField_Rejected(string field, string value, string message)
    {
        var r = await Save(New("SAI01", p => p[field] = value));
        Assert.False(r.Ok);
        Assert.Contains(message, r.Error);
        Assert.Null(await Promo("SAI01"));
    }

    [Fact]
    public async Task Create_UnknownProduct_Or_FixedWithoutMinimum_Rejected()
    {
        var a = await Save(New("SAI02", p => { p["applies"] = "Thuốc được chọn"; p["productIds"] = new JsonArray("MED-9999"); }));
        Assert.False(a.Ok);
        Assert.Contains("MED-9999", a.Error);
        var b = await Save(New("SAI03", p => { p["type"] = "Số tiền cố định"; p["value"] = 99000000; p["minimum"] = 0; }));
        Assert.False(b.Ok);
        Assert.Contains("tối thiểu", b.Error);
    }

    [Fact]
    public async Task Edit_KeepsServerUsedCount_AndBlocksLimitBelowUsed()
    {
        var before = await Promo("HEALTH10");
        var used = ShopService.Num(before, "used");
        var edit = (JsonObject)before!.DeepClone();
        edit["name"] = "Đổi tên";
        edit["used"] = 0;                                               // bản cũ / sai số lượt
        Assert.True((await Save(edit, "HEALTH10")).Ok);
        Assert.Equal(used, ShopService.Num(await Promo("HEALTH10"), "used"));

        edit["limit"] = 10;
        var r = await Save(edit, "HEALTH10");
        Assert.False(r.Ok);
        Assert.Contains("số lượt đã dùng", r.Error);
    }

    [Fact]
    public async Task UsedPromotion_CannotRenameOrDelete_ButCanPause()
    {
        var edit = (JsonObject)(await Promo("GIAM50"))!.DeepClone();
        edit["code"] = "GIAM50MOI";
        var rename = await Save(edit, "GIAM50");
        Assert.False(rename.Ok);
        Assert.Contains("không đổi mã", rename.Error);

        var delete = await _shop.DeletePromotionAsync(Admin, "VITAMIN20");
        Assert.False(delete.Ok);
        Assert.Contains("tạm dừng", delete.Error);

        Assert.True((await _shop.SetPromotionStatusAsync(Admin, "VITAMIN20", new PromotionStatusRequest("Tạm dừng"))).Ok);
        Assert.Equal("Tạm dừng", ShopService.Str(await Promo("VITAMIN20"), "status"));
        Assert.False((await _shop.SetPromotionStatusAsync(Admin, "VITAMIN20", new PromotionStatusRequest("Đã kết thúc"))).Ok);
    }

    [Fact]
    public async Task UnusedPromotion_CanRenameAndDelete()
    {
        Assert.True((await Save(New("CHUADUNG"))).Ok);
        Assert.True((await Save(New("DADOI"), "CHUADUNG")).Ok);
        Assert.Null(await Promo("CHUADUNG"));
        Assert.True((await _shop.DeletePromotionAsync(Admin, "DADOI")).Ok);
        Assert.Null(await Promo("DADOI"));
    }

    [Fact]
    public async Task Create_DuplicateCode_Rejected()
    {
        var r = await Save(New("health10"));
        Assert.False(r.Ok);
        Assert.Contains("đã tồn tại", r.Error);
    }
}
