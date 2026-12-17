import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ethers } from 'hardhat';

export interface Artifact {
  sources: string[];
  contracts: Record<string, { abi: any[]; bytecode: string }>;
}

export function loadArtifact(target: string): Artifact {
  return JSON.parse(readFileSync(path.join(__dirname, '..', 'artifacts', `${target}.json`), 'utf8'));
}

export async function deployFrom(art: Artifact, name: string, ...args: unknown[]): Promise<any> {
  const [signer] = await ethers.getSigners();
  const c = art.contracts[name];
  if (!c) throw new Error(`no contract ${name} in artifact`);
  const contract = await new ethers.ContractFactory(c.abi, c.bytecode, signer).deploy(...args);
  await contract.waitForDeployment();
  return contract;
}

export const send = async (p: Promise<any>) => (await p).wait();

export const json = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Map ? [...x.entries()] : x));

/** splitmix64, deterministic across runs */
export class Rng {
  private s: bigint;
  constructor(seed: number) {
    this.s = BigInt(seed) * 0x9e3779b97f4a7c15n + 1n;
  }
  next(): number {
    this.s = (this.s + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
    let z = this.s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
    z ^= z >> 31n;
    return Number(z >> 11n) / 2 ** 53;
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  /** log-uniform in [10^lo, 10^hi] */
  bigLog(lo: number, hi: number): bigint {
    const exp = lo + this.next() * (hi - lo);
    const whole = Math.floor(exp);
    const mantissa = BigInt(Math.floor(10 ** (exp - whole) * 1e6));
    const v = (mantissa * 10n ** BigInt(whole)) / 1_000_000n;
    return v > 0n ? v : 1n;
  }
}
