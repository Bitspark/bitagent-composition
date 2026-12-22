export type Sha1 = string;
export type Sha256 = `sha256:${string}`;
export type BundleJsonValue = null | string | number | boolean | BundleJsonValue[] | { readonly [key: string]: BundleJsonValue };
