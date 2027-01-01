/**
 * WeaponProfiles - 装备的主武器/弹药档案（可解释、可被想定覆盖）
 * 与装备库顶层 range/damage/fireRate/accuracy 配合使用，提供弹药基数、穿甲能力、
 * 间瞄属性（CEP/杀伤半径）等统一交战与筹划所需字段。
 */
const WEAPON_PROFILES = {
  tank: { key: 'main_gun', name: '主炮', ammo: 40, penetration: 0.82, category: 'direct', blastRadius: 0 },
  apc: { key: 'autocannon', name: '机关炮', ammo: 240, penetration: 0.45, category: 'direct', blastRadius: 0 },
  infantry: { key: 'rifle', name: '班组武器', ammo: 300, penetration: 0.12, category: 'direct', blastRadius: 0 },
  artillery: { key: 'howitzer', name: '榴弹炮', ammo: 36, penetration: 1.0, category: 'indirect', blastRadius: 90, cepRatio: 0.04, bypassArmor: true },
  air_defense: { key: 'sam', name: '防空导弹', ammo: 16, penetration: 0.72, category: 'direct', blastRadius: 0 },
  fighter: { key: 'cannon', name: '航炮', ammo: 450, penetration: 0.34, category: 'direct', blastRadius: 0 },
  fighter_heavy: { key: 'cannon', name: '航炮', ammo: 450, penetration: 0.36, category: 'direct', blastRadius: 0 },
  fighter_light: { key: 'cannon', name: '航炮', ammo: 360, penetration: 0.30, category: 'direct', blastRadius: 0 },
  bomber: { key: 'cannon', name: '航炮', ammo: 300, penetration: 0.25, category: 'direct', blastRadius: 0 },
  helicopter: { key: 'cannon', name: '航炮/火箭', ammo: 200, penetration: 0.40, category: 'direct', blastRadius: 0 },
  uav: { key: 'none', name: '侦察载荷', ammo: 0, penetration: 0.0, category: 'direct', blastRadius: 0 },
  awacs: { key: 'none', name: '无武装', ammo: 0, penetration: 0.0, category: 'direct', blastRadius: 0 },
  destroyer: { key: 'naval_gun', name: '舰炮', ammo: 80, penetration: 0.58, category: 'direct', blastRadius: 0 },
  frigate: { key: 'naval_gun', name: '舰炮', ammo: 64, penetration: 0.5, category: 'direct', blastRadius: 0 },
  carrier: { key: 'ciws', name: '近防系统', ammo: 120, penetration: 0.4, category: 'direct', blastRadius: 0 },
  landing_ship: { key: 'naval_gun', name: '舰炮', ammo: 40, penetration: 0.4, category: 'direct', blastRadius: 0 },
  submarine: { key: 'torpedo', name: '鱼雷', ammo: 12, penetration: 0.95, category: 'indirect', blastRadius: 70, cepRatio: 0.03, bypassArmor: true },
  default: { key: 'weapon', name: '主武器', ammo: 40, penetration: 0.5, category: 'direct', blastRadius: 0 }
};

function getWeaponProfile(equipmentType, equipData = {}) {
  const preset = WEAPON_PROFILES[equipmentType] || WEAPON_PROFILES.default;
  const custom = equipData.weaponProfile && typeof equipData.weaponProfile === 'object' ? equipData.weaponProfile : {};
  const profile = { ...preset, ...custom };
  // 想定/装备可覆盖弹药基数
  if (Number.isFinite(Number(equipData.ammo))) profile.ammo = Math.max(0, Math.round(Number(equipData.ammo)));
  if (Number.isFinite(Number(equipData.ammoMax))) profile.ammo = Math.max(profile.ammo, Math.round(Number(equipData.ammoMax)) - 0);
  if (equipData.weapons && Array.isArray(equipData.weapons) && !profile.key) profile.key = equipData.weapons[0];
  return profile;
}

module.exports = { WEAPON_PROFILES, getWeaponProfile };
