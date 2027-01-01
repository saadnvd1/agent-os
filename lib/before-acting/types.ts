export interface BeforeActing {
  run: string[];
  files: string[];
  for: "project" | "workspace";
}

export interface Held {
  // The project whose command said no.
  projectId: string;
  name: string;
  // Untrusted text from the command: fence it before an agent reads it.
  reason: string;
}
