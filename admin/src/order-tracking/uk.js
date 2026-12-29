"use strict";

const ttnLabel = /^ТТН\s+/iu;
const resumeLayout = /^ку[іы]гьу$/iu;
const novaName = "Нова пошта";
const cityPrefix = /^(?:м|місто|г|город|с|село|смт|с-ще|сел|селище)(?:\.\s*|\s+)/iu;
const cityLabel = /^(?!невідомо$|немає даних$|unknown$)[а-яіїєґa-z]+(?:[’'ʼ -][а-яіїєґa-z]+)*$/iu;
const addressWords = [
  /^(?:вул(?:иця)?|ул(?:ица)?|пров(?:улок)?|переулок|просп(?:ект)?|буд(?:инок)?|дом|кв(?:артира)?)$/iu,
  /^(?:бульв(?:ар)?|площа|площадь|алея|аллея|набережна|набережная|шосе|шоссе|узвіз|спуск)$/iu,
  /^(?:street|avenue|boulevard|square|alley|lane|road|embankment|prospect)$/iu,
];
const isCityLabel = (place) => cityLabel.test(place) && !/(?:^|\s)пр-т(?:\s|$)/iu.test(place) &&
  !place.split(/[ -]/u).some((word) => addressWords.some((pattern) => pattern.test(word)));
const regionName = /^[а-яіїєґ-]{2,24}[сцз]ька$/iu;
const regionLabel = /(?:^|[\s,(])([\p{L}’'ʼ-]+)\s+обл(?:асть|асті|астю|\.)?(?=$|[\s,)])/giu;
const regions = (value) => new Set(Array.from(value.matchAll(regionLabel), ([, name]) =>
  name.toLowerCase().replace(/[’'ʼ]/gu, "").replace(/([сцз]ьк)(?:ій|ої|ою|у)$/u, "$1а")));
const streetType = /(?:^|[\s,:])(?:вул(?:иця)?|пров(?:улок)?|просп(?:ект)?|буд(?:инок)?|ул(?:ица)?|street)/iu;
const streetLabel = new RegExp(streetType.source + String.raw`[.\s]`, "iu");
const orderStreetType = new RegExp(streetType.source + String.raw`|(?:^|[\s,:])(?:бульв(?:ар)?|площа|пр-т)`, "iu");
const orderStreet = new RegExp(`(?:${orderStreetType.source})[.\\s]`, "iu");
const houseNumberPrefix = new RegExp(`(?:${orderStreetType.source})` + String.raw`(?:[.:\s](?:\s*\d+[- ])?[\p{L}’'ʼ.:\s-]*)?$`, "iu");
const datedStreet = /^(?:(?:нп|нова пошта)(?:\s*:)?\s*)?\d+(?:-|\s+)\p{L}/iu;
const calendarStreet = new RegExp(
  String.raw`^(?:[1-9]|[12]\d|3[01])(?:-го)?\s+(?:` +
  "січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня|" +
  String.raw`января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?!\p{L})`, "iu");
const conjunction = /(?:або|чи|та|і|й|или|и)/u;
const alternativeMarker = `(?:${conjunction.source}|інший)`;
const pickupNoun = /(?:відділення|отделение|відд\.?|отд\.?|поштомат|почтомат|пункт(?: видачі)?)/u;
const orderNumber = /(?:(?:нп|нова пошта)(?:\s*:)?\s*)?(?:[№#]\s*)?[1-9]\d{0,5}(?:-(?:ше|ге|тє|те|ме|е|є|ий|ій|й|ое|ее))?/u;
const alternatives = String.raw`(?:\s+${conjunction.source}\s+${orderNumber.source})*`;
const pickupLabel = (noun, numbers) => {
  const label = /^(?:відд|отд)\.?$/iu.test(noun) ? "відділення" : noun;
  return numbers ? label + " №" + numbers.match(/\d+/gu).join(", №") : label;
};
const accessUnit = /(?:поверх|[эе]таж|під[’'ʼ]?їзд|подъезд|вхід|вход|корпус)(?!\p{L})/u;
const numberedAccess = new RegExp(String.raw`^\d+(?:-?(?:й|ій|ий|ой|го))?\s*${accessUnit.source}`, "iu");
const numberedComponent = new RegExp(String.raw`^${accessUnit.source}\s+(?=(?:[№#]\s*)?\d)`, "iu");
const accessDirection = /^(?:(?:вхід|вход)\s+(?:збоку(?!\p{L})|(?:з|із|зі|с|со|через|від|от)\s+\p{L})|корпус\s+\p{L}(?![\p{L}\d]))/iu;
const dateOrMeasure = (text) => calendarStreet.test(text) || /^\d{1,2}[.:/]\d/u.test(text) ||
  /^\d+[- ](?:річчя|летия|років|лет)(?!\p{L})/iu.test(text) ||
  /^\d+\s*(?:(?:кг|kg|хв)(?!\p{L})|м(?:\s*(?:$|[,;)])|\s+(?:від|до|от)\s+))/iu.test(text);
const accessClause = (text) => {
  while (!accessDirection.test(text)) {
    const component = numberedComponent.exec(text);
    if (!component) return false;
    const number = text.slice(component[0].length);
    if (dateOrMeasure(number)) return false;
    if (!numberedAccess.test(number)) return true;
    text = number.replace(/^\d+\s+/u, "");
  }
  return true;
};
const pickupBeforeAccess = (text) => accessClause(text.replace(/^\d+\s+/u, ""));
const secondaryNumber = (text, marked = false) => dateOrMeasure(text) ||
  (!marked && numberedAccess.test(text) && !pickupBeforeAccess(text));
const firstAlternative = new RegExp(String.raw`^${orderNumber.source}\s+${conjunction.source}\s+`, "iu");
const awaitsHouse = (text) => {
  const start = text.search(orderStreet);
  return start >= 0 && !/\d/u.test(text.slice(start).replace(/\d+(?:-го)?\s+\p{L}{3,}/u, ""));
};
const orderBrand = /(?:нп|нова пошта|нової пошти|новая почта|новой почты)/giu;
const addressPrefix = (text) => text.replace(orderBrand, "").replace(/,\s*$/u, "");
const numberedPickup = new RegExp(
  String.raw`(?<![\p{L}\d])(?:((?:[№#]\s*)?[1-9]\d{0,5})\s+)?(${pickupNoun.source})(?=[\s:(–—№#-])(\s*(?:[:(–—-]\s*)?` +
  String.raw`(?:${orderBrand.source}\s*(?:[:(–—-]\s*)?)?` +
  String.raw`(?:(?:номер|н\.)\s*(?::\s*)?)?(?:[№#]\s*)?)(\d+${alternatives})`, "giu");
const normalizeNumberedPickup = (value) => value.replace(numberedPickup, (raw, leading, noun, link, numbers, index) => {
  const introduced = /[№#\p{L}]/u.test(link);
  if (!leading && !introduced && !/[(–—-]/u.test(link)) return raw;
  const tail = value.slice(index + raw.length);
  const candidate = numbers + tail;
  const marked = /[№#]|номер/iu.test(link);
  if (secondaryNumber(candidate, marked)) {
    return leading ? leading + " " + noun + ", " + numbers : raw;
  }
  if (/\(\s*$/u.test(link) && !/^\s*\)/u.test(tail)) return raw;
  if (!leading) return pickupLabel(noun, numbers);
  const before = value.slice(0, index);
  if (!/\p{L}/u.test(addressPrefix(before))) return raw;
  if (!introduced && !awaitsHouse(before) && !pickupBeforeAccess(candidate) && !/^\s*(?:$|[,;.)])/u.test(tail)) return raw;
  const prefix = /[,;:(]\s*$/u.test(before) ? "" : leading + " ";
  return prefix + pickupLabel(noun, numbers);
});
const precedingNumber = new RegExp(
  String.raw`^([\p{L}\d’'ʼ.,();:№#/ -]*?)(?:^|[\s,;:])(${orderNumber.source}${alternatives})([,;]?)\s+$`, "iu");
const priorPoint = new RegExp(
  String.raw`(?:^|[\s,;(])(?:${pickupNoun.source}|${alternativeMarker})(?!\p{L})`, "iu");
const numberedBrand = new RegExp(String.raw`(?:^|[\s,;(])${orderBrand.source}\s*:?\s*[№#]?\s*\d`, "iu");
const numberedAddress = /\p{L}[\s,]+\d+[,;\s]+$/u;
const competingPoint = new RegExp(
  String.raw`(?:[,;(–—-]|\s${alternativeMarker}\s)\s*(?=[№#]|${orderBrand.source}|` +
  String.raw`(?:${orderNumber.source}\s+)?${pickupNoun.source}(?!\p{L}))`, "iu");
const namedPickup = new RegExp(String.raw`(?<!\p{L})${pickupNoun.source}(?!\p{L})`, "iu");
const detailPrefix = new RegExp(String.raw`^[\s,;:–—-]*(?:${orderBrand.source}[\s,;:–—-]+)?`, "iu");
const explicitNumber = /^(?:[№#]|н\.|номер\s*:?)\s*\d/iu;
const addressComponent = /(?:^|[\s,;])(?:кв(?:артира)?|буд(?:инок)?|оф(?:іс)?|корпус|поверх|[эе]таж|під[’'ʼ]?їзд|подъезд)\.?\s*$/iu;
const landmark = /^(?:буд(?:инок)?|магазин|маг|аптека|вхід|вход|кв(?:артира)?|офіс|тц|трц)\.?\s*[№#]?\s*\d+\p{L}?$/iu;
const openingHours = /^(?:24\s*\/\s*7|\d{1,2}[.:]\d{2}\s*[-–—]\s*\d{1,2}[.:]\d{2})(?!\d)/u;
const weight = /^(?:до\s*)?\d+\s*(?:кг|kg)(?!\p{L})/iu;
const entrance = /^(?:вхід|вход)\s+(?:збоку|(?:з|із|зі|с|со|через|від|от)\s+[\p{L}’'ʼ-]+)(?!\p{L})/iu;
const component = new RegExp(String.raw`^${accessUnit.source}\s+(?:[№#]\s*)?(?:\d+|\p{L})(?![\p{L}\d])`, "iu");
const qualifiers = [openingHours, weight, entrance, component, numberedAccess];
const nearby = /^(?:біля|поруч|около|возле)\s+\p{L}/iu;
const qualifier = (text) => {
  if (text.startsWith("(")) {
    const close = text.indexOf(")");
    if (close < 0) return;
    const detail = text.slice(1, close).trim();
    if (/[()]/u.test(detail) || namedPickup.test(detail)) return;
    if (nearby.test(detail)) return text.slice(close + 1);
    const rest = qualifier(detail)?.trim();
    if (rest == null || (/\d/u.test(rest) && !nearby.test(rest) && !landmark.test(rest))) return;
    return text.slice(close + 1);
  }
  for (const pattern of qualifiers) {
    const match = pattern.exec(text);
    if (match) return text.slice(match[0].length);
  }
};
const afterQualifier = (text) => {
  const rest = qualifier(text);
  if (rest == null) return;
  const suffix = rest.replace(/^\s*[,;:.–—-]?\s*/u, "");
  if (explicitNumber.test(suffix)) return { marker: suffix };
  if (/^\s*:/u.test(rest) || landmark.test(suffix) || !/\d/u.test(suffix)) return {};
  return { uncertain: true };
};
const typedAlternative = new RegExp(
  String.raw`[/.]\s*(?=(?:${pickupNoun.source}\s*(?:[№#]|номер)?\s*\d|${orderNumber.source}\s+${pickupNoun.source}(?!\p{L})))`, "iu");
const separateDescribedPoint = (value, isOrderCity) => {
  const name = namedPickup.exec(value);
  if (!name) return;
  const left = value.slice(0, name.index);
  const noun = name[0];
  const right = value.slice(name.index + noun.length).replace(detailPrefix, "");
  const detail = afterQualifier(right);
  const description = right.replace(/^\(?\s*/u, "");
  const unexplained = /^\p{L}/u.test(description) && /\d/u.test(description) &&
    !explicitNumber.test(description) && !orderStreet.test(description);
  const match = precedingNumber.exec(left);
  if (!match) {
    const compoundHouse = orderStreet.test(left) && /\d+(?:\p{L}|\/\d+)[,;]\s*$/u.test(left);
    if (numberedBrand.test(left) || (!compoundHouse && /[№#]\s*\d/u.test(left))) return;
    if (numberedAccess.test(right) && pickupBeforeAccess(right)) return;
    if (detail?.uncertain) return detail;
    if (detail?.marker) return { heading: pickupLabel(noun) + " " + detail.marker };
    if (detail || !right || landmark.test(right)) return { heading: pickupLabel(noun) };
    if (unexplained) return { uncertain: true };
    return;
  }
  const [, place, numbers, comma] = match;
  const numberedDetail = numberedAccess.test(description);
  if (place && (!/\p{L}/u.test(place) || priorPoint.test(place))) return;
  if (/^\d/u.test(place) && !datedStreet.test(place)) return;

  const multiple = firstAlternative.test(numbers);
  const beforeAccess = numberedDetail && pickupBeforeAccess(description);
  const address = addressPrefix(place).trim();
  const street = orderStreet.test(place);
  const brand = numberedBrand.test(place);
  const afterPlace = numberedAddress.test(place) || isOrderCity?.(address);
  const anchored = !place || multiple || !/^\d/u.test(numbers) || street || brand || afterPlace;
  const markedPickup = /^[№#]/u.test(numbers) && afterPlace;
  const separated = comma && place && beforeAccess && !numberedBrand.test(numbers) && !markedPickup;
  const house = !multiple && (separated || awaitsHouse(place) || addressComponent.test(place) ||
    calendarStreet.exec(address)?.[0] === address);
  if (beforeAccess && !house && !anchored) return { uncertain: true };

  const keepPrefix = street || /[№#]/u.test(place) || brand;
  const prefix = keepPrefix ? place.replace(/[),;:\s]+$/u, "") + ", " : "";
  const separatedNumber = /[,;:]\s*$/u.test(left.slice(0, left.lastIndexOf(numbers)));
  if (!beforeAccess && (house || (comma && !anchored))) {
    if (detail?.marker) return { heading: prefix + pickupLabel(noun) + " " + detail.marker };
    if (house && !comma && !separatedNumber && detail) return { uncertain: true };
    if (comma && !house && /\d/u.test(place)) return { uncertain: true };
    if (comma && (detail || !right || landmark.test(right))) {
      return detail?.uncertain ? detail : { heading: pickupLabel(noun) };
    }
    if (!detail && unexplained) return { uncertain: true };
  }
  if (!description) {
    if (!comma && !house && (afterPlace || (street && /\d$/u.test(place)))) {
      return { heading: prefix + numbers + " " + noun };
    }
    if (!comma && (house || !anchored) && !separatedNumber) return { uncertain: true };
    return;
  }
  if (!numberedDetail && !dateOrMeasure(description) && !accessClause(description) && !detail) return;
  const [details] = description.split(/(?<!\d):|:(?!\d)/u, 1);
  const next = competingPoint.exec(details) || typedAlternative.exec(details);
  const alternative = detail?.marker ?? (next && description.slice(next.index + next[0].length));
  const pickup = beforeAccess && house ? pickupLabel(noun, /^\d+/u.exec(description)[0]) : numbers + " " + noun;
  return { heading: prefix + pickup + (alternative ? ", " + alternative : "") };
};
const reversedPoint = new RegExp(
  String.raw`(^|[,;:(]|\s${conjunction.source}\s)\s*(${orderNumber.source}${alternatives})\s+` +
  String.raw`(${pickupNoun.source})(?=$|[\s:;,().])`, "giu");
const normalizeOrderPoints = (value) => value.replace(reversedPoint, (raw, separator, numbers, noun, index) => {
  const tail = value.slice(index + raw.length).trimStart();
  if (/^банк[уа](?!\p{L})/iu.test(tail)) return raw;
  if (/^[№#\d]/u.test(tail) && !secondaryNumber(tail)) return raw;
  const house = firstAlternative.exec(numbers);
  if (house && awaitsHouse(value.slice(0, index) + separator)) {
    return separator + house[0] + pickupLabel(noun, numbers.slice(house[0].length));
  }
  return separator + pickupLabel(noun, numbers);
});
const locationNumberPrefix = new RegExp(
  String.raw`(?:^|[\s,;(])(?!${alternativeMarker}\s*$)\p{L}[\p{L}’'ʼ-]*\s*$`, "iu");
const houseBeforePoint = new RegExp(
  String.raw`^[№#]\s*\d+[,;\s]+${pickupNoun.source}(?:\s*:)?(?:\s*[№#])?\s*\d`, "iu");
const branchNumber = /(?:^|[№#]|(відділення|отделение|поштомат|почтомат|пункт(?: видачі)?|нп|нова пошта)(?:\s*:)?(?:\s*[№#])?)\s*((\d+)[^\s:;,().]*)/giu;
const warehouseHeading = (value, namedOrder = false) => {
  const street = value.search(streetLabel);
  let heading = value;
  let first = null;
  const numbers = [];
  for (const match of value.matchAll(branchNumber)) {
    if (match.index >= heading.length) break;
    const [raw, label, token, digits] = match;
    first ??= digits;
    if (!label && street >= 0 && match.index >= street) continue;
    if (namedOrder && numbers.length) {
      if (!label && locationNumberPrefix.test(value.slice(0, match.index))) continue;
      if (/^(?:нп|нова пошта)$/iu.test(label) && !/[№#]/u.test(raw) &&
        secondaryNumber(token + value.slice(match.index + raw.length))) continue;
    }
    if (!numbers.length) {
      const end = value.indexOf(":", match.index + raw.length);
      if (end >= 0) heading = value.slice(0, end);
    }
    numbers.push(token);
  }
  return { heading, numbers, first };
};
const orderHeading = (description, isOrderCity) => {
  const unquoted = description.replace(/(?<!\p{L})(?:відд\.?|отд\.?|від\.)(?=\s*[\d№#(])/giu, "відділення ")
    .replace(/(["'])новая почта\1|«новая почта»/giu, " ");
  const described = separateDescribedPoint(unquoted, isOrderCity);
  if (described?.uncertain) return described;
  const numbered = normalizeNumberedPickup(described?.heading ?? unquoted);
  const value = normalizeOrderPoints(numbered);
  let fallback = null;
  for (const { index, 1: label, 3: digits } of value.matchAll(branchNumber)) {
    const before = value.slice(0, index);
    const [intro] = value.slice(index).split(orderStreet, 1);
    const house = !label && (houseNumberPrefix.test(before) ||
      (houseBeforePoint.test(intro) && locationNumberPrefix.test(addressPrefix(before))));
    if (datedStreet.test(intro) || house) {
      fallback ??= digits;
      continue;
    }
    const afterAddress = fallback || orderStreet.test(before) || numberedAddress.test(before);
    if (label) return warehouseHeading(afterAddress ? value.slice(index) : value, true);
    if (!afterAddress) break;
    fallback = digits;
    break;
  }
  return fallback ? { heading: "", numbers: [], first: fallback } : warehouseHeading(value);
};
const warehouseLabel = /^(?:[\p{L}’'ʼ. -]+[,:]\s*)?(?:(?:нп|мобільне)\s+)?(відділення|отделение|поштомат|почтомат|пункт(?: видачі)?|нп|нова пошта)(?:\s*:)?\s*/iu;
const lockerLabel = /поштомат|почтомат/iu;
const branchLabel = /відділення|отделение/iu;
const brandedHeading = new RegExp(
  String.raw`^((?:[\p{L}’'ʼ. -]+[,:]\s*)?(?:відділення|отделение|поштомат|почтомат))\s+` +
  String.raw`(?:${orderBrand.source}|(["'])${orderBrand.source}\2|«${orderBrand.source}»|“${orderBrand.source}”)(?=$|[\s:№#])`, "iu");
const warehousePoint = (value, ordered, isOrderCity) => {
  const normalized = value.replace(/(["'])нова пошта\1|«нова пошта»/giu, " ")
    .replace(/^(\d+)-ше\s+відділення(?=$|[\s:;,().])/iu, "Відділення №$1");
  const parsed = ordered ? orderHeading(normalized, isOrderCity) : warehouseHeading(normalized.replace(brandedHeading, "$1"));
  if (parsed.uncertain) return parsed;
  const { heading, numbers, first } = parsed;
  const [prefix = "", label] = warehouseLabel.exec(heading) ?? [];
  const kind = lockerLabel.test(label) ? "locker" : branchLabel.test(label) ? "warehouse" : null;
  const text = heading.slice(prefix.length);
  const match = /^[№#]?\s*([1-9]\d{0,5})(?=$|[\s;,.()])/u.exec(text);
  if (lockerLabel.test(heading) && branchLabel.test(heading)) {
    const point = { first, numbers, ambiguous: true };
    if (ordered && match?.[1] === first) point.kind = kind;
    return point;
  }
  return { first, numbers, kind: !text || match ? kind : null, branch: match?.[1] };
};
const deliveryLabel = /^відправлення отримано(?: (\d{2}[.-]\d{2}[.-]\d{4}(?: \d{2}:\d{2}:\d{2})?))?\.?$/iu;
const acceptanceLabel = /^(?:прибув на відділення|відправлення (?:прийнято|в дорозі|у відділенні|прибуло (?:до|у|на) відділення|передано кур’єру))\.?$/iu;
const cityWord = /^(?!Не$|Невідомо$)[А-ЯІЇЄҐ][а-яіїєґ]+(?:[’'ʼ][а-яіїєґ]+)?$/u;
const isTransitCity = (place) => {
  const parts = place.split(/[ -]/);
  return parts.length <= 2 && parts.every((part) => cityWord.test(part));
};
const inCity = /^відправлення у місті ([а-яіїєґ’'ʼ -]{2,80})\.?$/iu;
const conflictingHandoff = [
  /^(?:не$|ні$|нет$|невідом|неизвест|немає|очіку|ожида|створ|созда|оформ|надан|відсут|заборон|затрим)/iu,
  /^(?:частин|частич|пошкод|повреж|втрач|утер|видален|удален|отказ|возврат|отмен|анул|переадрес)/iu,
  /^(?:пряму|шляху|дорозі|пути|дороге|приб(?:ув|ул|утт|уд|ыл|ыт)|завантаж)/iu,
  /^(?:відділен|отделени|поштомат|почтомат|кур[’'ʼ]?єр|курьер)/iu,
  /^(?:отрим|одерж|получ|вручен|видан|доставл|адресат|клієнтом|клиентом|відхилен|отклон)/iu,
  /^не(?:прийнят|принят|переда|відправ|отправ|надан|достав|отрим|вручен)/iu,
  /^(?:not$|no$|never|unknown|unaccepted|missing|pend|await|wait|creat|part|damag|lost|cancel|reject|refus)/iu,
  /^(?:return|redirect|rerout|delivered|undeliver|receiv|collect|arriv|transit|courier|destination)/iu,
  /^(?:recipient|consignee|addressee|denied|payment|paid)$/iu,
];
const handoff = /^(?:прийнят[оеіа]|принят[оаы]?|прийняли|приняли|accepted)$/iu;
const parcel = /^(?:відправлення|отправление|посилк[ау]|посылк[ау]|вантаж|груз|shipment|parcel|package|cargo)$/iu;
const shipping = /^(?:перевез|перевоз|відправ|отправ|достав|перевіз|send|ship|deliver|carrier|dispatch)/iu;
const consistentWithHandoff = (label) => {
  if (label.length > 256 || !/^\p{L}[\p{L}’'ʼ .,()-]*$/u.test(label)) return false;
  if (/[.,]{2}|[,. -]$/u.test(label.replace(/\.$/u, "")) || /[()]/u.test(label.replace(/\([^()]+\)/gu, ""))) return false;
  const tokens = label.match(/[\p{L}’'ʼ]+/gu) ?? [];
  if (tokens.some((word) => conflictingHandoff.some((conflict) => conflict.test(word)))) return false;
  const shipment = tokens.some((word) => parcel.test(word));
  if (tokens.some((word) => handoff.test(word))) {
    return tokens.length === 1 || shipment || tokens.some((word) => shipping.test(word));
  }
  const last = tokens.at(-1);
  return shipment && tokens.some((word) => /^(?:у|в|на|in|at)$/iu.test(word)) &&
    last.length > 1 && !/^(?:місті|городе|селі|селе|селищі|місто|in|at)$/iu.test(last);
};
const transitLabels = {
  41: inCity,
  5: /^відправлення прямує до міста ([а-яіїєґ’'ʼ -]{2,80})\.?$/iu,
  6: /^відправлення у місті ([а-яіїєґ’'ʼ -]{2,80}), орієнтовна доставка до відділення-([1-9]\d{0,5}) (\d{2})-(\d{2})\. очікуйте додаткове повідомлення про прибуття\.?$/iu,
  7: /^прибув у відділення\.?$/iu,
  8: /^прибув на відділення \(завантажено в поштомат\)\.?$/iu,
  101: /^на шляху до одержувача\.?$/iu,
};
const shortTransitLabels = {
  5: /^відправлення прямує до м\. ([а-яіїєґ’'ʼ -]{2,80})\.$/iu,
  6: /^відправлення у м\. ([а-яіїєґ’'ʼ -]{2,80})\. очікуйте повідомлення про прибуття$/iu,
};
const matchTransitLabel = (code, label) => transitLabels[code]?.exec(label) ?? shortTransitLabels[code]?.exec(label);
const returnLabel = /^повернення(?: відправнику)?\.?$|повернуто|повернено|повернення товару|часткове повернення|відправлення отримано (?:після повернення|відправником)/iu;
const refusalLabel = /відмов(?:а від отримання|ився|илася|ивсь)/iu;
const redirectLabel = /переадресовано/iu;
const problemLabel = /повернен|поверну|відмов|не отриман|зворотн|переадрес|скасова|відправник(?:ом|у)|частков/iu;

const aliases = { киев: "київ", kiev: "kyiv", иван: "іван" };
const latin = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z",
  и: "y", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh",
  щ: "shch", ь: "", ю: "iu", я: "ia",
};
const spellingVariant = (left, right) => {
  const a = Object.hasOwn(aliases, left) ? aliases[left] : left;
  const b = Object.hasOwn(aliases, right) ? aliases[right] : right;
  if (a === b) return true;
  const [native, roman] = /^[a-z]+$/.test(a) ? [b, a] : [a, b];
  if (!/^[a-z]+$/.test(roman) || !/^[а-яіїєґ]+$/u.test(native)) return false;
  return [...native].map((char) => latin[char] ?? char).join("") === roman;
};

const positionList = (numbers) => {
  const ranges = [];
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i];
    while (numbers[i + 1] === numbers[i] + 1) i++;
    ranges.push(first === numbers[i] ? first : `${first}–${numbers[i]}`);
  }
  return ranges.join(", ");
};

const replies = {
  invalid: "Вкажи 14 цифр ТТН після 📦. Для кількох посилок напиши 📦 1/2 номер.",
  invalidPositions: "Після двокрапки вкажи номери позицій або діапазони, наприклад «: 1-4, 7».",
  denied: "Змінювати ТТН можуть лише адміністратори групи.",
  closed: "Замовлення закрите. ТТН не змінено.",
  closedNote: "Замовлення закрите. Щоб вручну поставити «Відправлено», напиши окремий 📦.",
  inactive: "Спершу встанови активний статус замовлення. Якщо клієнт підтвердив замовлення, напиши 👌, а потім додай ТТН.",
  occupied: "Місце зайняте. Для заміни напиши 📦 replace 1/2 номер зі своїм місцем і кількістю.",
  conflict: "Кількість посилок не збігається. Для зміни напиши 📦 total і нову кількість.",
  used: "Ця ТТН вже зареєстрована. Знайди номер у пошуку групи. Якщо прив’язка помилкова й замовлення ще не виконане, " +
    "напиши під тим замовленням 📦 remove N, де N — місце посилки, і підтвердь вилучення.",
  absent: "Немає такої посилки. Перевір місце й номер ТТН.",
  rejectedNumber: "Цю ТТН відхилено. Вкажи інший номер для цієї посилки.",
  clearReservation: (slot) => `Скасувати очікування нової ТТН для посилки №${slot}?`,
  reservation: (slot) => `№${slot} (очікує ТТН)`,
  same: "Кількість посилок не змінилася.",
  blocked: "Підтвердження доступне лише за браку даних або неоднозначного написання без явних суперечностей.",
  running: "Автоматичні зміни статусу для цього замовлення вже дозволені.",
  resume: "Дозволити автоматичну зміну статусу після наступної перевірки всіх ТТН?",
  resumed: "Автоматичні зміни статусу дозволено. ТТН не змінено.",
  verified: "Прив’язку вже підтверджено.",
  stale: "Підтвердження недійсне. Перевір дані та надішли команду ще раз.",
  progress: (count, total) => `📦 Зареєстровано ТТН: ${count}/${total}.`,
  withPositions: (list) => ` У посилці позиції: ${positionList(list)}.`,
  badPositions: (list) => `У замовленні немає цих позицій або їхня кількість нульова: ${positionList(list)}.`,
  takenPositions: (list) => `Ці позиції вже в інших посилках: ${positionList(list)}.`,
  changePositions: (slot, old, next) =>
    `Змінити позиції в посилці №${slot} з ${positionList(old)} на ${positionList(next)}?`,
  remove: (slot, suffix) => `Вилучити прив’язку ТТН №${slot} (…${suffix}) до цього замовлення?`,
  cleared: "Прив’язку вилучено. У замовленні більше немає ТТН.",
  replace: (slot, old, next) => `Замінити ТТН №${slot} з …${old} на …${next}?`,
  total: (old, next, removed, clears) => (clears
    ? "Вилучити всі прив’язки ТТН і скинути кількість посилок?"
    : `Змінити кількість посилок з ${old} на ${next}?`) +
    (removed.length ? ` Буде вилучено: ${removed.join(", ")}.` : ""),
  verify: (slot, suffix) => `Отримувача посилки №${slot} (…${suffix}) перевірено вручну?`,
  confirm: (summary, token) => `${summary}\nДля підтвердження протягом 10 хвилин напиши\n📦 confirm ${token}`,
  confirmed: "Прив’язку ТТН підтверджено. Видачу перевірить бот.",
};

module.exports = {
  ttnLabel, resumeLayout, replies, positionList, novaName, cityPrefix, isCityLabel, regionName, regions,
  warehousePoint, spellingVariant,
  deliveryLabel, acceptanceLabel, consistentWithHandoff, isTransitCity, matchTransitLabel, returnLabel, refusalLabel, redirectLabel, problemLabel,
};
