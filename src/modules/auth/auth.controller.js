import * as service from "./auth.service.js";
import { loginDto } from "./dto/login.dto.js";
import { refreshDto } from "./dto/refresh.dto.js";
import { changePasswordDto } from "./dto/changePassword.dto.js";
import { registerDto } from "./dto/register.dto.js";
import { hashToken } from "../../shared/utils/hash.js";
import * as repo from "./auth.repository.js";
import { forgotPasswordDto } from "./dto/forgotPassword.dto.js";
import { resetPasswordDto } from "./dto/resetPassword.dto.js";

export const login = async (req, res) => {
  try {
    const data = loginDto(req.body);
    const result = await service.login(data);
    res.json(result);
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
};

export const refresh = async (req, res) => {
  try {
    const token = refreshDto(req.body);
    const result = await service.refresh(token);
    res.json(result);
  } catch (e) {
    res.status(401).json({ message: e.message });
  }
};

const passwordResetRequestMessage = "Nếu email tồn tại, hướng dẫn đặt lại mật khẩu sẽ được gửi đến hộp thư của bạn.";

export const forgotPassword = async (req, res) => {
  let data;
  try {
    data = forgotPasswordDto(req.body);
  } catch (e) {
    return res.status(400).json({ message: e.message });
  }

  try {
    await service.requestPasswordReset(data.email);
    return res.json({ message: passwordResetRequestMessage });
  } catch (e) {
    console.error("Password reset request failed:", e.message);
    return res.status(500).json({ message: "Chưa thể xử lý yêu cầu. Vui lòng thử lại sau." });
  }
};

export const resetPassword = async (req, res) => {
  let data;
  try {
    data = resetPasswordDto(req.body);
  } catch (e) {
    return res.status(400).json({ message: e.message });
  }

  try {
    await service.resetPasswordWithToken(data);
    return res.json({ message: "Đặt lại mật khẩu thành công. Hãy đăng nhập bằng mật khẩu mới." });
  } catch (e) {
    if (e.code === "INVALID_PASSWORD_RESET_TOKEN") {
      return res.status(400).json({ message: "Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn." });
    }
    console.error("Password reset failed:", e.message);
    return res.status(500).json({ message: "Chưa thể đặt lại mật khẩu. Vui lòng thử lại sau." });
  }
};

export const createUser = async (req, res) => {
  try {
    const data = registerDto(req.body);
    const result = await service.createUser(data);
    const { password: _password, ...safeUser } = result;
    res.status(201).json(safeUser);
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
};

export const changePassword = async (req, res) => {
  try {
    const data = changePasswordDto(req.body);
    const userId = req.user.id;

    await service.changePassword(userId, data);
    res.json({ message: "Password changed successfully" });
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
};

export const logout = async (req, res) => {
  try {
    const token = req.body?.refreshToken;
    if (!token) return res.status(400).json({ message: "Refresh token is required" });

    const hashed = hashToken(token);
    await repo.deleteRefreshToken(hashed);

    res.json({ message: "Logged out" });
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
};
