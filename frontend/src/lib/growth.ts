import type { GrowthRuleIn } from '../api/schema.gen'

export const BYTE_UNITS = { B: 1, KiB: 2 ** 10, MiB: 2 ** 20, GiB: 2 ** 30, TiB: 2 ** 40, PiB: 2 ** 50 }

export function growthUnit(value: unknown): value is GrowthRuleIn['unit'] {
  return typeof value === 'string' && (value === '%' || Object.hasOwn(BYTE_UNITS, value))
}

export function validAmount(amount: number, unit: GrowthRuleIn['unit']): boolean {
  return Number.isSafeInteger(amount) && amount > 0 && (unit === '%' || amount * BYTE_UNITS[unit] < 2 ** 63)
}
