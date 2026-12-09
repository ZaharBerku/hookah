"use strict";

const net = require("node:net");
const dns = require("node:dns");

const PRIVATE_HOST_MESSAGE = "the URL host resolves to a private or local address";

const blocked = new net.BlockList();
for (const [prefix, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) {
  blocked.addSubnet(prefix, bits, "ipv4");
}
for (const [prefix, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  blocked.addSubnet(prefix, bits, "ipv6");
}
const globalUnicastV6 = new net.BlockList();
globalUnicastV6.addSubnet("2000::", 3, "ipv6");

const isPrivateAddress = (address) => {
  if (net.isIPv4(address)) return blocked.check(address, "ipv4");
  if (net.isIPv6(address)) return !globalUnicastV6.check(address, "ipv6") || blocked.check(address, "ipv6");
  return true;
};

const systemLookup = (hostname, options, callback) => dns.lookup(hostname, options, callback);

const createPublicLookup =
  (lookup = systemLookup) =>
  (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      const unsafe = addresses.find(({ address }) => isPrivateAddress(address));
      if (unsafe || addresses.length === 0) return callback(new Error(PRIVATE_HOST_MESSAGE));
      if (options.all) return callback(null, addresses);
      return callback(null, addresses[0].address, addresses[0].family);
    });
  };

// Runs at connect time, so the checked address is the one the socket uses (no DNS rebinding gap).
const publicLookup = createPublicLookup();

const bareHostname = (url) => url.hostname.replace(/^\[|\]$/g, "");

const parseHttpsUrl = (raw, base) => {
  let url;
  try {
    url = new URL(raw, base);
  } catch {
    throw new Error("url is not a valid URL");
  }
  if (url.protocol !== "https:") throw new Error("only https:// URLs are accepted");
  const host = bareHostname(url);
  if (net.isIP(host) && isPrivateAddress(host)) throw new Error(PRIVATE_HOST_MESSAGE);
  return url;
};

const assertPublicHost = (url, lookup = systemLookup) =>
  new Promise((resolve, reject) => {
    const host = bareHostname(url);
    if (net.isIP(host)) {
      if (isPrivateAddress(host)) reject(new Error(PRIVATE_HOST_MESSAGE));
      else resolve([{ address: host, family: net.isIP(host) }]);
      return;
    }
    createPublicLookup(lookup)(host, { all: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });

module.exports = { PRIVATE_HOST_MESSAGE, isPrivateAddress, publicLookup, parseHttpsUrl, assertPublicHost };
