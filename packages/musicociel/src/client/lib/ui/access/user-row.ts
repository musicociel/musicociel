export interface UserRow {
  id: string;
  name: string;
  email?: string;
  emailVerified?: boolean;
  localUsername?: string;
  hasPassword?: boolean;
  disabled?: boolean;
  identities: Array<{ provider: string; subject: string; username?: string }>;
  grants: Array<{ scope: string; roles: string[] }>;
}
