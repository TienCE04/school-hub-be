export const resetPasswordDto = (data) => {
  const token = typeof data?.token === "string" ? data.token.trim() : "";
  const newPassword = typeof data?.newPassword === "string" ? data.newPassword : "";
  if (token.length < 32 || token.length > 128) {
    throw new Error("Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.");
  }
  if (newPassword.length < 6 || Buffer.byteLength(newPassword, "utf8") > 72) {
    throw new Error("Mật khẩu mới cần dài từ 6 ký tự và tối đa 72 byte.");
  }
  return { token, newPassword };
};
