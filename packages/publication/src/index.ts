export interface PublicationFile {
  path: string;
  sha256: string;
  size: number;
  lfs?: boolean;
}

export interface Publication {
  format: 1;
  version: string;
  generated: string;
  files: PublicationFile[];
  base?: string;
  index?: string;
}
