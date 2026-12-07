export const canDeletePost = (user, post, member) => {
  if (user.role === "ADMIN") return true;
  if (!member || member.status !== "ACTIVE") return false;
  if (post.authorId === user.id) return true;
  return user.role === "TEACHER" && member.user?.role === "TEACHER" && post.author?.role === "STUDENT";
};
