import { forbiddenPorts } from "@/lib/dev-instance/pickPort";

// The live AgentOS server's ports: its own, and the ones its env names.
export const livePorts = () => {
  const banned = forbiddenPorts(process.env, null);
  const own = Number(process.env.PORT);
  if (Number.isInteger(own) && own > 0) banned.add(own);
  return banned;
};
