export const forgotPasswordDto = (data) => {
  const email = typeof data?.email === "string" ? data.email.trim() : "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Vui lòng nhập email hợp lệ.");
  }
  return { email };
};
