/** docs/12 §6b — for the storage screens (client and server): what each kind of store wants in its fields. */
export const STORAGE_PRESETS: Array<{ key: string; label: string; endpoint: string; region: string; pathStyle: boolean; hint: string }> = [
  { key: "r2", label: "Cloudflare R2", endpoint: "https://<account id>.r2.cloudflarestorage.com", region: "auto", pathStyle: true, hint: "R2 › Manage API tokens › Create token (Object Read & Write, this bucket). The account ID is on the R2 overview page." },
  { key: "aws", label: "Amazon S3", endpoint: "https://s3.<region>.amazonaws.com", region: "ap-south-1", pathStyle: false, hint: "An IAM user with s3:GetObject, PutObject, DeleteObject and ListBucket on this bucket." },
  { key: "supabase", label: "Supabase Storage (S3)", endpoint: "https://<project ref>.supabase.co/storage/v1/s3", region: "ap-south-1", pathStyle: true, hint: "Project Settings › Storage › S3 Connection: enable it and create an access key. Region = the project's region." },
  { key: "b2", label: "Backblaze B2", endpoint: "https://s3.<region>.backblazeb2.com", region: "us-west-004", pathStyle: true, hint: "App Keys › Add a New Application Key for this bucket. The endpoint is on the bucket's page." },
  { key: "wasabi", label: "Wasabi", endpoint: "https://s3.<region>.wasabisys.com", region: "ap-southeast-1", pathStyle: true, hint: "Access Keys › Create new access key." },
  { key: "spaces", label: "DigitalOcean Spaces", endpoint: "https://<region>.digitaloceanspaces.com", region: "blr1", pathStyle: false, hint: "API › Spaces Keys › Generate New Key." },
  { key: "other", label: "Other S3-compatible (MinIO…)", endpoint: "https://s3.example.com", region: "us-east-1", pathStyle: true, hint: "Any store that speaks the S3 API." },
];
