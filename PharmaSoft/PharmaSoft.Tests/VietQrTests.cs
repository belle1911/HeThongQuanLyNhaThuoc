using PharmaSoft.Web.Shop;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Kiểm tra chuỗi VietQR (chuẩn EMVCo) để app ngân hàng quét được.</summary>
public class VietQrTests
{
    [Fact]
    public void Crc16_MatchesStandardCheckValue()
    {
        // Giá trị kiểm tra chuẩn của CRC-16/CCITT-FALSE cho "123456789"
        Assert.Equal(0x29B1, VietQr.Crc16("123456789"));
    }

    /// <summary>Tách chuỗi EMVCo thành các trường id → giá trị.</summary>
    private static Dictionary<string, string> Parse(string s)
    {
        var result = new Dictionary<string, string>();
        for (var i = 0; i < s.Length;)
        {
            var id = s.Substring(i, 2); var len = int.Parse(s.Substring(i + 2, 2));
            result[id] = s.Substring(i + 4, len);
            i += 4 + len;
        }
        return result;
    }

    [Fact]
    public void Payload_HasBankAccountAmountContent_AndValidCrc()
    {
        // Số tài khoản thử, không phải tài khoản thật
        var payload = VietQr.Payload(VietQr.BinOf("MB")!, "0123456789", 97830, "DH67247046");
        var f = Parse(payload);
        Assert.Equal("01", f["00"]);
        Assert.Equal("12", f["01"]);                    // mã dùng một lần có số tiền
        var account = Parse(f["38"]);
        Assert.Equal("A000000727", account["00"]);      // NAPAS
        Assert.Equal("QRIBFTTA", account["02"]);        // chuyển đến số tài khoản
        var beneficiary = Parse(account["01"]);
        Assert.Equal("970422", beneficiary["00"]);      // MB Bank
        Assert.Equal("0123456789", beneficiary["01"]);
        Assert.Equal("704", f["53"]);
        Assert.Equal("97830", f["54"]);
        Assert.Equal("VN", f["58"]);
        Assert.Equal("DH67247046", Parse(f["62"])["08"]);
        // CRC tính trên toàn bộ chuỗi trước giá trị CRC (gồm cả "6304")
        Assert.Equal(VietQr.Crc16(payload[..^4]).ToString("X4"), payload[^4..]);
    }

    [Theory]
    [InlineData("Thanh toán đơn DH123 – Hồng", "THANH TOAN DON DH123 HONG")]
    [InlineData("PS261130101530", "PS261130101530")]
    [InlineData("Nội dung rất dài vượt quá hai mươi lăm ký tự", "NOI DUNG RAT DAI VUOT QUA")]
    public void CleanContent_RemovesMarksAndLimitsLength(string input, string expected)
    {
        Assert.Equal(expected, VietQr.CleanContent(input));
    }

    [Theory]
    [InlineData("MB", "970422")]
    [InlineData("mb", "970422")]
    [InlineData("970436", "970436")]
    [InlineData("XYZ", null)]
    public void BinOf_AcceptsShortNameOrBin(string bank, string? bin) => Assert.Equal(bin, VietQr.BinOf(bank));

    [Fact]
    public void NotConfigured_WithoutAccountNumber()
    {
        Assert.False(new PaymentOptions("MB", "", "HOANG LE BAO LINH").Configured);
        Assert.True(new PaymentOptions("MB", "0123456789", "").Configured);
    }
}
