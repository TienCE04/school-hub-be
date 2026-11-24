const limits = {
  phone: 32, birthDate: 10, story: 1000, emailPersonal: 254,
  nameSchool: 255, nameClass: 255, major: 255, department: 255, title: 255, avatar: 2048,
};

export const updateProfileDto = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Profile must be an object");
  const dto = {};
  for (const [key, limit] of Object.entries(limits)) {
    if (data[key] === undefined) continue;
    if (data[key] !== null && typeof data[key] !== "string") throw new Error(`${key} must be a string`);
    const value = data[key]?.trim() || null;
    if (value && value.length > limit) throw new Error(`${key} must be at most ${limit} characters`);
    dto[key] = value;
  }
  if (dto.emailPersonal && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dto.emailPersonal)) throw new Error("Invalid personal email");
  if (dto.birthDate) {
    const date = new Date(`${dto.birthDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.birthDate) || Number.isNaN(date.getTime())
      || date.toISOString().slice(0, 10) !== dto.birthDate || date > new Date()) throw new Error("Invalid birth date");
  }
  if (dto.avatar) {
    let url;
    try { url = new URL(dto.avatar); } catch { throw new Error("Invalid avatar URL"); }
    if (!["https:", "http:"].includes(url.protocol)) throw new Error("Avatar must be an uploaded image URL");
  }
  if (!Object.keys(dto).length) throw new Error("No profile fields to update");
  return dto;
};
