// The site tries them in this order, until the image loads. The frontend has the same list, for profiles.
const fallbackIPFSUrls = [
  "https://ipfs.filebase.io/ipfs/",
  "https://gateway.pinata.cloud/ipfs/",
  "https://ipfs.orbitor.dev/ipfs/",
  // Last, as it limits images shown on other sites
  "https://ipfs.io/ipfs/",
];

export function fromIPFSImageURLtoImageURL(originUrl?: string): string[] {
  return fallbackIPFSUrls.map(ipfsUrl => encodeURI((originUrl || "").replace("ipfs://", ipfsUrl)));
}
