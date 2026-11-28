using System.Net;
using System.Net.Mail;

namespace PharmaSoft.Web.Auth;

/// <summary>
/// Gửi email qua SMTP (mục "Smtp" trong appsettings): mã OTP và hóa đơn cho khách hàng.
/// Chưa cấu hình SMTP thì chạy chế độ demo: API trả mã OTP về để giao diện hiển thị (Auth:ExposeOtp).
/// </summary>
public class OtpSender
{
    private readonly IConfiguration _config;
    private readonly ILogger<OtpSender> _log;

    public OtpSender(IConfiguration config, ILogger<OtpSender> log) { _config = config; _log = log; }

    public bool SmtpConfigured => !string.IsNullOrWhiteSpace(_config["Smtp:Host"]);

    /// <summary>Có trả mã OTP về giao diện hay không (chỉ dùng khi chưa có SMTP).</summary>
    public bool ExposeOtp => !SmtpConfigured && _config.GetValue("Auth:ExposeOtp", true);

    public Task<bool> SendAsync(string email, string name, string code, string purpose)
    {
        var subject = purpose switch
        {
            "register" => "PHARMASOFT - Mã xác minh đăng ký",
            "phone" => "PHARMASOFT - Mã xác minh số điện thoại",
            _ => "PHARMASOFT - Mã khôi phục mật khẩu",
        };
        var body = $"Xin chào {name},\n\nMã OTP của bạn là: {code}\nMã có hiệu lực trong 5 phút. Không chia sẻ mã này cho bất kỳ ai.\n\nPHARMASOFT";
        return SendMailAsync(email, subject, body, html: false);
    }

    /// <summary>Gửi email (văn bản hoặc HTML). Trả về false nếu chưa cấu hình SMTP hoặc gửi lỗi.</summary>
    public async Task<bool> SendMailAsync(string to, string subject, string body, bool html)
    {
        if (!SmtpConfigured) return false;
        try
        {
            using var client = new SmtpClient(_config["Smtp:Host"], _config.GetValue("Smtp:Port", 587))
            {
                EnableSsl = _config.GetValue("Smtp:EnableSsl", true),
                Credentials = new NetworkCredential(_config["Smtp:User"], _config["Smtp:Password"]),
            };
            var from = _config["Smtp:From"] is { Length: > 0 } f ? f : _config["Smtp:User"] ?? "no-reply@pharmasoft.vn";
            await client.SendMailAsync(new MailMessage(from, to, subject, body) { IsBodyHtml = html });
            return true;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "Không gửi được email tới {Email}", to);
            return false;
        }
    }
}
