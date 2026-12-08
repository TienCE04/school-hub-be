const escapeHtml = (value) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

export const sendPasswordResetEmail = async ({ email, name, token }) => {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.PASSWORD_RESET_EMAIL_FROM;
  const resetUrl = process.env.PASSWORD_RESET_URL;
  if (!apiKey || !from || !resetUrl) {
    throw new Error("Password reset email is not configured");
  }

  const url = new URL(resetUrl);
  if (!['https:', 'http:'].includes(url.protocol) || (process.env.NODE_ENV === "production" && url.protocol !== "https:")) {
    throw new Error("Password reset URL must use HTTPS in production");
  }
  url.searchParams.set("token", token);
  const link = url.toString();
  const safeName = escapeHtml(name || "bạn");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "Đặt lại mật khẩu School Hub",
      html: `<p>Xin chào ${safeName},</p><p>Nhấn liên kết bên dưới để đặt lại mật khẩu School Hub. Liên kết có hiệu lực trong 30 phút và chỉ dùng được một lần.</p><p><a href="${escapeHtml(link)}">Đặt lại mật khẩu</a></p><p>Nếu bạn không yêu cầu thao tác này, hãy bỏ qua email.</p>`,
      text: `Xin chào ${name || "bạn"},\n\nMở liên kết sau để đặt lại mật khẩu School Hub. Liên kết có hiệu lực trong 30 phút và chỉ dùng được một lần.\n${link}\n\nNếu bạn không yêu cầu thao tác này, hãy bỏ qua email.`,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Password reset email provider returned ${response.status}`);
  }
};
