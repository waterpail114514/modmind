export const placementSlots = ['thirdperson_righthand', 'firstperson_righthand', 'gui', 'head', 'ground', 'fixed', 'thirdperson_lefthand', 'firstperson_lefthand'];
export const identity = { rotation: [0, 0, 0], translation: [0, 0, 0], scale: [1, 1, 1] };
export const wearableSlots = ['back', 'chest'];
export const fittingAnchors = { back: [0,18,2.25], chest: [0,18,-2.25] };
export const fittingViews = { oblique: '斜视 45°', rear: '正后', left: '左侧', right: '右侧', front: '正前' };
export function isWearableSlot(key) { return wearableSlots.includes(key); }
export const slotNames = {
    thirdperson_righthand: '手持 · 右手', thirdperson_lefthand: '手持 · 左手', firstperson_righthand: '第一人称 · 右手',
    firstperson_lefthand: '第一人称 · 左手', gui: '物品栏', head: '头戴', ground: '掉落物', fixed: '展示框',
    back: '背部试戴', chest: '胸前试戴'
};
export const limits = { rotation: [-360, 360], translation: [-80, 80], scale: [-4, 4] };
export function isPlacementSlot(key) { return placementSlots.some(slot => slot === key); }
export function checkChanges(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length)
        throw new Error('请选择要调整的摆放场景');
    for (const [slot, pose] of Object.entries(value)) {
        if (!(isPlacementSlot(slot) || isWearableSlot(slot)) || !pose || typeof pose !== 'object' || Object.keys(pose).length !== 3)
            throw new Error('摆放场景或变换无效');
        for (const key of ['translation', 'rotation', 'scale']) {
            const v = pose[key], [min, max] = limits[key];
            if (!Array.isArray(v) || v.length !== 3 || !v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max))
                throw new Error('摆放参数超出范围：' + key);
        }
    }
}
export function slotPose(slots, slot) {
    const other = slot === 'thirdperson_lefthand' ? 'thirdperson_righthand' : slot === 'firstperson_lefthand' ? 'firstperson_righthand' : slot;
    const raw = slots[slot] ?? slots[other];
    const triple = (key) => {
        const v = raw?.[key];
        return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [...v] : [...identity[key]];
    };
    return { rotation: triple('rotation'), translation: triple('translation'), scale: triple('scale') };
}
// Java display defaults from the vanilla generated, handheld and block parent models.
const generated = {
    ground: { translation: [0, 2, 0], scale: [.5, .5, .5] }, head: { rotation: [0, 180, 0], translation: [0, 13, 7] },
    thirdperson_righthand: { translation: [0, 3, 1], scale: [.55, .55, .55] },
    firstperson_righthand: { rotation: [0, -90, 25], translation: [1.13, 3.2, 1.13], scale: [.68, .68, .68] },
    fixed: { rotation: [0, 180, 0] }
};
export const builtinParents = {
    'item/generated': generated, 'builtin/generated': {},
    'item/handheld': { ...generated, thirdperson_righthand: { rotation: [0, -90, 55], translation: [0, 4, .5], scale: [.85, .85, .85] },
        thirdperson_lefthand: { rotation: [0, 90, -55], translation: [0, 4, .5], scale: [.85, .85, .85] },
        firstperson_lefthand: { rotation: [0, 90, -25], translation: [1.13, 3.2, 1.13], scale: [.68, .68, .68] } },
    'block/block': { gui: { rotation: [30, 225, 0], scale: [.625, .625, .625] }, ground: { translation: [0, 3, 0], scale: [.25, .25, .25] },
        fixed: { scale: [.5, .5, .5] }, thirdperson_righthand: { rotation: [75, 45, 0], translation: [0, 2.5, 0], scale: [.375, .375, .375] },
        firstperson_righthand: { rotation: [0, 45, 0], scale: [.4, .4, .4] }, firstperson_lefthand: { rotation: [0, 225, 0], scale: [.4, .4, .4] } }
};
