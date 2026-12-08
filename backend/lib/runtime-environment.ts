export function isProductionRuntime(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "production" ||
    env.APP_ENV === "production" ||
    env.VERCEL_ENV === "production" ||
    env.RAILWAY_ENVIRONMENT_NAME?.toLowerCase() === "production"
  );
}
