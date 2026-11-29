using System.Globalization;
using System.Text;

namespace PharmaSoft.Web.Shop;

/// <summary>Tài khoản nhận tiền chuyển khoản (mục "Payment" trong cấu hình).</summary>
public record PaymentOptions(string BankId, string AccountNo, string AccountName)
{
    public bool Configured => VietQr.BinOf(BankId) != null && VietQr.Digits(AccountNo).Length >= 6;

    public static PaymentOptions From(IConfiguration cfg) =>
        new(cfg["Payment:BankId"]?.Trim() ?? "", cfg["Payment:AccountNo"]?.Trim() ?? "", cfg["Payment:AccountName"]?.Trim() ?? "");
}

/// <summary>
/// Tạo chuỗi VietQR (chuẩn EMVCo / NAPAS 247) để mọi app ngân hàng quét được: chuyển đến tài khoản, kèm số tiền và nội dung.
/// Mã được tạo ngay trên server, không gọi dịch vụ bên ngoài.
/// </summary>
public static class VietQr
{
    /// <summary>Mã ngân hàng (BIN) theo tên viết tắt.</summary>
    private static readonly Dictionary<string, (string Bin, string Name)> Banks = new(StringComparer.OrdinalIgnoreCase)
    {
        ["MB"] = ("970422", "MB Bank (Ngân hàng TMCP Quân đội)"),
        ["VCB"] = ("970436", "Vietcombank"),
        ["TCB"] = ("970407", "Techcombank"),
        ["BIDV"] = ("970418", "BIDV"),
        ["ICB"] = ("970415", "VietinBank"),
        ["VTB"] = ("970415", "VietinBank"),
        ["ACB"] = ("970416", "ACB"),
        ["VBA"] = ("970405", "Agribank"),
        ["TPB"] = ("970423", "TPBank"),
        ["VPB"] = ("970432", "VPBank"),
        ["SHB"] = ("970443", "SHB"),
        ["STB"] = ("970403", "Sacombank"),
        ["VIB"] = ("970441", "VIB"),
        ["OCB"] = ("970448", "OCB"),
    };

    public static string Digits(string? s) => new((s ?? "").Where(char.IsDigit).ToArray());

    /// <summary>BIN 6 số của ngân hàng: nhận tên viết tắt (MB, VCB...) hoặc chính mã BIN.</summary>
    public static string? BinOf(string? bankId)
    {
        if (string.IsNullOrWhiteSpace(bankId)) return null;
        if (Banks.TryGetValue(bankId.Trim(), out var b)) return b.Bin;
        var digits = Digits(bankId);
        return digits.Length == 6 && digits.StartsWith("970") ? digits : null;
    }

    public static string BankNameOf(string? bankId) =>
        bankId != null && Banks.TryGetValue(bankId.Trim(), out var b) ? b.Name : Banks.Values.FirstOrDefault(x => x.Bin == Digits(bankId)).Name ?? bankId ?? "";

    /// <summary>Nội dung chuyển khoản: bỏ dấu, chỉ giữ chữ, số, khoảng trắng; tối đa 25 ký tự (giới hạn của nhiều ngân hàng).</summary>
    public static string CleanContent(string? content)
    {
        var noMarks = new string((content ?? "").Normalize(NormalizationForm.FormD)
            .Where(c => CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark).ToArray())
            .Replace('đ', 'd').Replace('Đ', 'D');
        var clean = System.Text.RegularExpressions.Regex.Replace(new string(noMarks.Select(c => char.IsAsciiLetterOrDigit(c) ? c : ' ').ToArray()), " +", " ").Trim().ToUpperInvariant();
        return clean.Length > 25 ? clean[..25] : clean;
    }

    private static string Field(string id, string value) => id + value.Length.ToString("D2") + value;

    /// <summary>Chuỗi QR chuyển khoản đến tài khoản. amount &lt;= 0 thì người chuyển tự nhập số tiền.</summary>
    public static string Payload(string bin, string accountNo, double amount, string content)
    {
        var account = Field("00", "A000000727") + Field("01", Field("00", bin) + Field("01", Digits(accountNo))) + Field("02", "QRIBFTTA");
        var sb = new StringBuilder()
            .Append(Field("00", "01"))
            .Append(Field("01", amount > 0 ? "12" : "11"))      // 12 = mã dùng một lần (có số tiền), 11 = mã tĩnh
            .Append(Field("38", account))
            .Append(Field("53", "704"));                          // VNĐ
        if (amount > 0) sb.Append(Field("54", Math.Round(amount).ToString(CultureInfo.InvariantCulture)));
        sb.Append(Field("58", "VN"));
        var note = CleanContent(content);
        if (note.Length > 0) sb.Append(Field("62", Field("08", note)));
        sb.Append("6304");
        return sb + Crc16(sb.ToString()).ToString("X4");
    }

    /// <summary>CRC-16/CCITT-FALSE (đa thức 0x1021, giá trị đầu 0xFFFF) theo chuẩn EMVCo.</summary>
    public static ushort Crc16(string data)
    {
        ushort crc = 0xFFFF;
        foreach (var b in Encoding.ASCII.GetBytes(data))
        {
            crc ^= (ushort)(b << 8);
            for (var i = 0; i < 8; i++) crc = (crc & 0x8000) != 0 ? (ushort)((crc << 1) ^ 0x1021) : (ushort)(crc << 1);
        }
        return crc;
    }
}
