import { fromIPFSImageURLtoImageURL } from "./ipfs";

describe("fromIPFSImageURLtoImageURL", () => {
  it("offers the image from several gateways", () => {
    const urls = fromIPFSImageURLtoImageURL("ipfs://Qm1/my image.png");
    expect(new Set(urls).size).toBeGreaterThan(1);
    for (const url of urls) expect(url).toMatch(/^https:\/\/[^/]+\/ipfs\/Qm1\/my%20image\.png$/);
  });

  it("leaves other addresses alone", () => {
    expect(new Set(fromIPFSImageURLtoImageURL("https://x.io/a.png"))).toEqual(
      new Set(["https://x.io/a.png"]),
    );
  });
});
