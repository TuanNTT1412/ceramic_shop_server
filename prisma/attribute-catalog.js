const kgVersion = 'kg-v1-3316b40e76112304ccd0';

// [code, displayName, aliases, domainEntityId?]
const catalog = [
  ['STYLE', 'Phong cách', 'PRODUCT', 'MULTIPLE', [
    ['MODERN', 'Hiện đại', ['modern'], 'Style:modern'],
    ['MINIMALIST', 'Tối giản', ['minimalist'], 'Style:minimalist'],
    ['CLASSIC', 'Cổ điển', ['classic'], 'Style:classic'],
    ['INDOCHINE', 'Indochine', [], 'Style:indochine'],
  ]],
  ['USAGE', 'Công dụng', 'PRODUCT', 'MULTIPLE', [
    ['DECORATION', 'Trang trí', ['decoration'], 'Usage:decoration'],
    ['FLOWER_ARRANGEMENT', 'Cắm hoa', ['flower arrangement']],
    ['TEA_DRINKING', 'Uống trà', ['tea drinking']],
    ['DINING', 'Ăn uống', ['dining']],
  ]],
  ['SPACE', 'Không gian', 'PRODUCT', 'MULTIPLE', [
    ['LIVING_ROOM', 'Phòng khách', ['living room']],
    ['DINING_ROOM', 'Phòng ăn', ['dining room']],
    ['WORK_DESK', 'Bàn làm việc', ['work desk']],
  ]],
  ['OCCASION', 'Mục đích mua', 'PRODUCT', 'MULTIPLE', [
    ['HOUSEWARMING', 'Tân gia', ['housewarming']],
    ['BIRTHDAY', 'Sinh nhật', ['birthday']],
    ['EVERYDAY_USE', 'Sử dụng hằng ngày', ['everyday use']],
  ]],
  ['TECHNIQUE', 'Kỹ thuật chế tác', 'PRODUCT', 'MULTIPLE', [
    ['HANDBUILDING', 'Tạo hình bằng tay', ['handbuilding'], 'ManufacturingProcess:handbuilding'],
    ['WHEEL_THROWING', 'Tạo hình trên bàn xoay', ['bàn xoay', 'wheel throwing'], 'ManufacturingProcess:wheel-throwing'],
  ]],
  ['CERAMIC_TYPE', 'Loại gốm', 'VARIANT', 'SINGLE', [
    ['PORCELAIN', 'Sứ', ['porcelain'], 'CeramicType:porcelain'],
    ['BONE_CHINA', 'Sứ xương', ['bone china'], 'CeramicType:bone-china'],
    ['STONEWARE', 'Stoneware', [], 'CeramicType:stoneware'],
    ['EARTHENWARE', 'Earthenware', [], 'CeramicType:earthenware'],
  ]],
  ['MATERIAL', 'Chất liệu', 'VARIANT', 'MULTIPLE', [
    ['BONE_ASH', 'Tro xương', ['bone ash'], 'Material:bone-ash'],
    ['FIRECLAY', 'Đất chịu lửa', ['fireclay'], 'Material:fireclay'],
    ['STONEWARE_CLAY', 'Đất stoneware', ['stoneware clay'], 'Material:stoneware-clay'],
  ]],
  ['GLAZE', 'Loại men', 'VARIANT', 'MULTIPLE', [
    ['CRACKLE', 'Men rạn', ['crackle glaze'], 'Glaze:crackle-glaze'],
    ['MEN_NGOC', 'Men ngọc', [], 'Glaze:men-ngoc'],
    ['WHITE', 'Men trắng', ['white glaze'], 'Glaze:white-glaze'],
    ['BROWN', 'Men nâu', ['brown glaze'], 'Glaze:brown-glaze'],
    ['REACTIVE_FIRING', 'Men hỏa biến', [], 'Glaze:reactive-firing-glaze'],
    ['MEN_LAM', 'Men lam', []],
  ]],
  ['COLOR', 'Màu sắc', 'VARIANT', 'MULTIPLE', [
    ['WHITE', 'Trắng', ['white'], 'Color:trang'],
    ['BLACK', 'Đen', ['black'], 'Color:den'],
    ['RED', 'Đỏ', ['red'], 'Color:do'],
    ['YELLOW', 'Vàng', ['yellow'], 'Color:vang'],
    ['GREEN', 'Xanh lá cây', ['xanh lá', 'green'], 'Color:xanh-la-cay'],
    ['OCEAN_BLUE', 'Xanh nước biển', [], 'Color:xanh-nuoc-bien'],
    ['BROWN', 'Nâu', ['brown'], 'Color:nau'],
  ]],
  ['FINISH', 'Bề mặt', 'VARIANT', 'MULTIPLE', [
    ['GLOSSY', 'Bóng', ['bề mặt bóng', 'glossy'], 'Finish:glossy'],
    ['MATTE', 'Mờ', ['bề mặt mờ', 'matte', 'matt'], 'Finish:matte'],
  ]],
  ['SHAPE', 'Hình dáng', 'VARIANT', 'SINGLE', [
    ['ROUND', 'Tròn', ['round']],
    ['CYLINDER', 'Trụ', ['cylinder']],
    ['JAR', 'Dáng vò', []],
    ['TAPERED', 'Dáng thuôn', ['tapered']],
  ]],
].map(([code, displayName, scope, cardinality, values]) => ({
  code,
  displayName,
  scope,
  cardinality,
  isRequired: false,
  values: values.map(([code, displayName, aliases, domainEntityId = null]) => ({
    code, displayName, aliases, domainEntityId, domainKgVersion: domainEntityId ? kgVersion : null,
  })),
}));

module.exports = { catalog, kgVersion };
