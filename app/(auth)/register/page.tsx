import { RegisterForm } from "@/components/auth/RegisterForm";

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect?: string | string[] }>;
}) {
  const params = await searchParams;
  const redirectParam = Array.isArray(params.redirect) ? params.redirect[0] : params.redirect;

  return <RegisterForm redirectParam={redirectParam} />;
}
