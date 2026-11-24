import prisma from "../../config/prisma.js";

const profileSelect = {
  phone: true, birthDate: true, story: true, emailPersonal: true,
  nameSchool: true, nameClass: true, major: true, department: true, title: true,
};
const userSelect = {
  id: true, name: true, email: true, studentCode: true, avatar: true,
  role: true, createdAt: true, updatedAt: true,
  profile: { select: profileSelect },
};
const response = (record) => {
  if (!record) throw Object.assign(new Error("User not found"), { statusCode: 404 });
  const { profile, ...user } = record;
  // Keep the existing flat fields so older app versions still work.
  return { ...Object.fromEntries(Object.keys(profileSelect).map((key) => [key, profile?.[key] ?? null])), user };
};

export const getProfile = async (userId) => response(await prisma.user.findUnique({
  where: { id: userId }, select: userSelect,
}));

export const updateProfile = async (userId, data) => prisma.$transaction(async (tx) => {
  const existing = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!existing) throw Object.assign(new Error("User not found"), { statusCode: 404 });
  const { avatar, ...profile } = data;
  if (avatar !== undefined) await tx.user.update({ where: { id: userId }, data: { avatar } });
  if (Object.keys(profile).length) await tx.profile.upsert({
    where: { userId }, update: profile, create: { userId, ...profile },
  });
  return response(await tx.user.findUnique({ where: { id: userId }, select: userSelect }));
});
