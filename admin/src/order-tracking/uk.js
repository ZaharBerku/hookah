"use strict";

const ttnLabel = /^ТТН\s+/iu;
const ttnAttemptLabel = /^(?:\d+\/\d+\s+)?ТТН(?=[\s:№#])/iu;
const ttnWord = /(?<!\p{L})ТТН(?!\p{L})/iu;
const novaName = "Нова пошта";
const cityPrefix = /^(?:м|місто|г|город|с|село|смт|с-ще|сел|селище)(?:\.\s*|\s+)/iu;
const cityLabel = /^(?!невідомо$|немає даних$|unknown$)[а-яіїєґa-z]+(?:[’'ʼ -][а-яіїєґa-z]+)*$/iu;
const addressWords = [
  /^(?:вул(?:иця)?|ул(?:ица)?|пров(?:улок)?|переулок|просп(?:ект)?|буд(?:инок)?|дом|кв(?:артира)?)$/iu,
  /^(?:бульв(?:ар)?|площа|площадь|алея|аллея|набережна|набережная|шосе|шоссе|узвіз|спуск)$/iu,
  /^(?:street|avenue|boulevard|square|alley|lane|road|embankment|prospect)$/iu,
];
const abbreviatedStreet = /(?:^|\s)(?:пр-т|б-р|мкр(?:-н)?)(?:\s|$)/iu;
const compoundStreet = /(?:^|\s)(?:майдан|проїзд|тупик|мікрорайон)\s|\s(?:проїзд|тупик|мікрорайон)$/iu;
const hasStreetType = (place) => abbreviatedStreet.test(place) || compoundStreet.test(place) ||
  place.split(/[ -]/u).some((word) => addressWords.some((pattern) => pattern.test(word)));
const isCityLabel = (place) => cityLabel.test(place) && !hasStreetType(place);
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
const streetDate = String.raw`(?:[1-9]|[12]\d|3[01])(?:-го)?\s+(?:` +
  "січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня|" +
  String.raw`января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?!\p{L})`;
const calendarStreet = new RegExp("^" + streetDate, "iu");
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
const streetAnniversary = String.raw`\d+[- ](?:річчя|летия|років|лет)(?!\p{L})`;
const anniversary = new RegExp("^" + streetAnniversary, "iu");
const dateOrMeasure = (text) => calendarStreet.test(text) || /^\d{1,2}[.:/]\d/u.test(text) || anniversary.test(text) ||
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
const alternativeEnd = new RegExp(String.raw`^(?:${pickupNoun.source})?\.?$`, "iu");
const awaitsHouse = (text) => {
  const start = text.search(orderStreet);
  return start >= 0 && !/\d/u.test(text.slice(start).replace(/\d+(?:-го)?\s+\p{L}{3,}/u, ""));
};
const orderBrand = /(?:нп|нова пошта|нової пошти|новая почта|новой почты)/giu;
const quotedBrand = String.raw`(?:(?<quote>["'])${orderBrand.source}\k<quote>|«${orderBrand.source}»|“${orderBrand.source}”)`;
const headingBrand = `(?:${orderBrand.source}|${quotedBrand})`;
const postalIntroduction = new RegExp(
  String.raw`(?<![\p{L}\d])(?:${headingBrand}[\s,;:–—-]*(?:(?:номер|н\.)\s*:?\s*)?|^(?:номер|н\.)\s*:?\s*)` +
  String.raw`(?=(?:[№#]\s*)?\d+(?:\s*[,;]\s*|\s+)${pickupNoun.source}(?!\p{L}))`, "iu");
const addressPrefix = (text) => text.replace(orderBrand, "").replace(/,\s*$/u, "");
const numberedPickup = new RegExp(
  String.raw`(?<![\p{L}\d])(?:((?:[№#]\s*)?[1-9]\d{0,5})\s+)?(${pickupNoun.source})(?=[\s:(–—№#-])(\s*(?:[:(–—-]\s*)?` +
  String.raw`(?:${orderBrand.source}\s*(?:[:(–—-]\s*)?)?` +
  String.raw`(?:(?:номер|н\.)\s*(?::\s*)?)?(?:[№#]\s*)?)(\d+${alternatives})`, "giu");
const normalizeNumberedPickup = (value) => value.replace(numberedPickup, (raw, leading, noun, link, numbers, index) => {
  const introduced = /[№#\p{L}]/u.test(link);
  const tail = value.slice(index + raw.length);
  const choices = firstAlternative.test(numbers) && alternativeEnd.test(tail.trim());
  if (!leading && !introduced && !choices && !/[(–—-]/u.test(link)) return raw;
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
const dashedBrand = new RegExp("(?<!\\p{L})(" + orderBrand.source + ")-(?=\\d)", "iu");
const brandOnly = new RegExp("^" + headingBrand + "$", "iu");
const numberedAddress = /\p{L}[\s,]+\d+[,;\s]+$/u;
const competingPoint = new RegExp(
  String.raw`(?:[,;(–—-]|\s${alternativeMarker}\s)\s*(?=[№#]|${orderBrand.source}|` +
  String.raw`(?:${orderNumber.source}\s+)?${pickupNoun.source}(?!\p{L}))`, "iu");
const namedPickup = new RegExp(String.raw`(?<!\p{L})${pickupNoun.source}(?!\p{L})`, "iu");
const pickupNames = new RegExp(namedPickup, "giu");
const detailPrefix = new RegExp(String.raw`^[\s,;:–—-]*(?:${headingBrand}(?:[\s,;:–—-]+|(?=[№#])|$))?`, "iu");
const numberMarker = /(?:[№#]|н\.|номер\s*:?)/iu;
const explicitNumber = new RegExp(String.raw`^${numberMarker.source}\s*\d`, "iu");
const addressComponent = /(?:^|[\s,;])(?:кв(?:артира)?|буд(?:инок)?|оф(?:іс)?|д(?:ім|ом)?|корп(?:ус)?|прим|поверх|[эе]таж|під[’'ʼ]?їзд|подъезд)\.?\s*$/iu;
const landmark = /^(?:буд(?:инок)?|магазин|маг|аптека|вхід|вход|кв(?:артира)?|офіс|тц|трц)\.?\s*[№#]?\s*\d+\p{L}?$/iu;
const allDay = /(?<!\d)24\s*\/\s*7(?!\d)/u;
const unmarkedHours = new RegExp(String.raw`(?<!\p{L}|${numberMarker.source}\s*)${allDay.source}(?!\p{L})`, "giu");
const leadingHours = new RegExp(
  String.raw`^(\D*(?:${orderStreet.source}\s*${streetDate}\D*)?)${unmarkedHours.source}(?:$|[\s,;:.–—-]+)`, "iu");
const isHouseNumber = (hours) => hours && awaitsHouse(hours[1]) &&
  !namedPickup.test(hours[1]) && !numberedBrand.test(hours[0]);
const hoursBeforePickup = String.raw`${unmarkedHours.source}[\s,;]+`;
const trailingHours = new RegExp(`${hoursBeforePickup}$`, "iu");
const pickupAfterHours = new RegExp(String.raw`(${hoursBeforePickup})(${pickupNoun.source})(?!\p{L})`, "giu");
const openingHours = new RegExp(String.raw`^(?:${allDay.source}|\d{1,2}[.:]\d{2}\s*[-–—]\s*\d{1,2}[.:]\d{2}(?!\d))`, "u");
const qualifiedLocation = (place) => {
  const parts = place.split(",");
  const name = parts.pop().trim();
  if (!parts.length) return false;
  if (/(?:^|\s)(?:(?:мікро)?район|р-н|мкр(?:-н)?)\.?$/iu.test(name)) return true;
  // A capital initial can start a street name even after a region.
  return cityPrefix.test(name) && (!/^\p{L}[.\s]/u.test(name) ||
    (/^\p{Ll}/u.test(name) && regions(parts.at(-1)).size === 1));
};
const weight = /^(?:до\s*)?\d+\s*(?:кг|kg)(?!\p{L})/iu;
const entrance = /^(?:вхід|вход)\s+(?:збоку|через\s+арку|з\s+торця|(?:з|із|зі|с|со|через|від|от)\s+(?<place>[\p{L}’'ʼ-]+))(?!\p{L})/iu;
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
const afterQualifier = (text, competing) => {
  const rest = qualifier(text);
  if (rest == null) return;
  const suffix = rest.replace(/^\s*[,;:.–—-]?\s*/u, "");
  if (!competing && explicitNumber.test(suffix)) {
    if (rest.trimStart() === suffix && entrance.exec(text)?.groups.place) return { uncertain: true };
    return { marker: suffix };
  }
  if (/^\s*:/u.test(rest) || landmark.test(suffix) || !/\d/u.test(suffix)) return {};
  return { uncertain: true };
};
const pickupLink = String.raw`(?:\s+${orderBrand.source})?\s*(?::\s*)?`;
const typedHeading = String.raw`(?:${orderBrand.source}\s+)?${pickupNoun.source}${pickupLink}`;
const typedPickup = String.raw`(?:${typedHeading}(?:(?:[№#]|номер)\s*)?\d+|${orderNumber.source}\s+${pickupNoun.source}(?!\p{L}))`;
const nextPickup = String.raw`(?:${hoursBeforePickup})?${typedPickup}`;
const typedAlternative = String.raw`[/.]\s*(?=${nextPickup})`;
const adjacentPickups = new RegExp(
  String.raw`(?<![\p{L}\d])(?!${typedHeading}${allDay.source})(${typedPickup})\s*${typedAlternative}`, "giu");
// Keep the type after 24/7 without assigning it the trailing 7 as a pickup number.
const detailAlternative = new RegExp(
  String.raw`${hoursBeforePickup}(?=${pickupNoun.source}(?!\p{L}))|${typedAlternative}`, "iu");
const pickupSeparator = String.raw`(?:[,;](?:\s*${conjunction.source}\s)?|\s${conjunction.source}\s)`;
const bankBranch = /^\s*банк[уа]?(?!\p{L})/iu;
const civicNumber = /\p{L}[\s,]+\d+([- ]?\p{L}|\/\d+)?[.,;]?(?:\s*\()?$/u;
const headingNumber = new RegExp(String.raw`^${pickupLink}(${numberMarker.source}\s*)?([1-9]\d{0,5})(?=$|[\s,;:./()])`, "iu");
const followingPickup = new RegExp(
  String.raw`^(?:\s+${orderBrand.source})?\s*(?<separator>${pickupSeparator}|[/.])\s*(?:${hoursBeforePickup})?` +
  String.raw`(?:(?<introducer>${headingBrand}|інший)\s*:?\s*(?=${numberMarker.source}|\d))?` +
  String.raw`(?<point>${typedPickup}|(?:${numberMarker.source}\s*)?[1-9]\d{0,5})(?![\p{L}\d])`, "iu");
const pickupAlternative = (text) => {
  const match = followingPickup.exec(text);
  if (!match) return;
  const { separator, introducer, point } = match.groups;
  const noun = namedPickup.exec(point)?.[0];
  if (!noun && !introducer && !explicitNumber.test(point) && !/[\p{L}/]/u.test(separator)) return;
  const tail = text.slice(match[0].length);
  if (bankBranch.test(tail)) return { noun, landmark: true };
  const number = point.match(/\d+/u)[0];
  const detail = secondaryNumber(number + tail) || openingHours.test(number + tail);
  const standalone = !/\p{L}/u.test(separator) && !tail.trim();
  return { noun, kind: noun && pickupKind(pickupLabel(noun)), number: detail ? null : number, standalone };
};
const distinctPickup = (next, kind, first) => next &&
  ((next.number && next.number !== first) || (next.kind && next.kind !== kind));
// Competing points can constrain a match without providing an original point for consent.
const comparison = (noun, first) => ({ heading: pickupLabel(noun), first, numbers: [] });
const adjacentNoun = new RegExp(String.raw`^\s+(${pickupNoun.source})(?!\p{L})`, "iu");
const adjacentPickup = (tail, kind) => {
  const match = adjacentNoun.exec(tail);
  if (!match) return;
  const type = pickupKind(pickupLabel(match[1]));
  if (!type || type === kind) return;
  const rest = tail.slice(match[0].length).replace(/^\s*\(?/u, "").replace(detailPrefix, "");
  if (bankBranch.test(rest) || explicitNumber.test(rest) || (/^\d/u.test(rest) && !secondaryNumber(rest))) return;
  return match[1];
};
const numberBeforePickup = (left) => {
  const part = left.split(/[,;]/u).at(-1).trim();
  return /\d/u.test(part) && !trailingHours.test(left) && qualifier(part)?.trim() !== "";
};
const locationName = (text) => text.replace(/\p{Quotation_Mark}/gu, "").replace(/[\s.,;:–—-]+$/u, "");
const separateDescribedPoint = (value, isOrderCity) => {
  const name = namedPickup.exec(value);
  if (!name) return;
  const left = value.slice(0, name.index).replace(/,\s*$/u, ", ")
    .replace(/^(.*\p{L})\s+[–—]\s+(?=[№#]\s*\d+\s*$)/u, (raw, place) => isOrderCity?.(place) ? place + " " : raw);
  const noun = name[0];
  const suffix = value.slice(name.index + noun.length);
  const right = suffix.replace(detailPrefix, "");
  const nextPoint = pickupAlternative(suffix);
  const competing = !!nextPoint?.noun;
  const kind = pickupKind(pickupLabel(noun));
  const detail = afterQualifier(right, competing);
  const description = right.replace(/^\(?\s*/u, "");
  const numberText = description.replace(detailPrefix, "");
  const marked = explicitNumber.test(numberText);
  const unexplained = /^\p{L}/u.test(description) && /\d/u.test(description) &&
    !marked && !orderStreet.test(description);
  if (kind && /^[1-9]\d{0,5}\.\s+$/u.test(left) && brandOnly.test(suffix.trim())) {
    return { heading: pickupLabel(noun, left) };
  }
  const prefixText = /,\s*$/u.test(left) ? left.replace(dashedBrand, "$1 ") : left;
  const match = !trailingHours.test(left) && precedingNumber.exec(prefixText);
  const [, place = left, numbers = "", comma] = match || [];
  const numberedDetail = numberedAccess.test(description);
  if (match && place && (!/\p{L}/u.test(place) || priorPoint.test(place))) return;
  if (match && /^\d/u.test(place) && !datedStreet.test(place)) return;

  const multiple = firstAlternative.test(numbers);
  const beforeAccess = numberedDetail && pickupBeforeAccess(description);
  const address = addressPrefix(place).trim();
  const street = orderStreet.test(place);
  const brand = numberedBrand.test(place);
  const city = isOrderCity?.(address) && (!address.includes("(") || /^[^()]*\([^()]+\)[^\p{L}\d()]*$/u.test(address));
  const afterPlace = numberedAddress.test(place) || city;
  const direction = kind && !comma && !bankBranch.test(right) && /(?:^|[\s,;])(?:у|в|на)$/iu.test(place);
  const directed = direction && !/\d|[,;]\S+$/u.test(place);
  if (match && direction && !directed && !street && !brand) {
    const civicPrefix = /^\D*\p{L}[\s,]+\d+[,;]\s*\p{L}+$/u.test(place);
    if (civicPrefix && /^[№#]\s*\d+$/u.test(numbers) && !/\d/u.test(right) && !namedPickup.test(right)) {
      return { heading: pickupLabel(noun, numbers) };
    }
    return { uncertain: true };
  }
  const anchored = !place || multiple || !/^\d/u.test(numbers) || street || brand || afterPlace || directed;
  const markedPickup = /^[№#]/u.test(numbers) && afterPlace;
  const separated = comma && place && beforeAccess && !numberedBrand.test(numbers) && !markedPickup;
  const house = !multiple && (separated || awaitsHouse(place) || addressComponent.test(place) ||
    calendarStreet.exec(address)?.[0] === address);
  const separatedNumber = /[,;:]\s*$/u.test(left.slice(0, left.lastIndexOf(numbers)));
  const after = headingNumber.exec(suffix);
  const civic = !allDay.test(place) && civicNumber.exec(place.trimEnd());
  const afterCivic = civic && (separatedNumber || civic[1]);
  const possibleHouse = house || (!anchored && !afterCivic);
  if (match && possibleHouse && !comma && !separatedNumber && !detail?.marker &&
    openingHours.test(description) && (!qualifiedLocation(place) || allDay.test(description))) {
    return { uncertain: true };
  }
  const unboundNumber = !street && !brand && !civic && /\d/u.test(place);
  const earlier = brand || /[№#]\s*\d/u.test(place) || unboundNumber;
  const numberedPlace = !marked && /^(\D+?)(?:[№#]\s*|\s)\d/u.exec(description);
  const locationDetail = nextPoint?.landmark || landmark.test(right) || nearby.test(description) ||
    bankBranch.test(right.replace(namedPickup, "")) || (numberedPlace && locationNumberPrefix.test(locationName(numberedPlace[1])));
  if (match && kind && !comma && unboundNumber && !/[№#]/u.test(numbers) && locationDetail && /\d/u.test(right)) {
    return { uncertain: true };
  }
  // Bind the number before stripping the brand or a numbered landmark after the comma.
  if (kind && comma) {
    const afterStreet = street && separatedNumber && civic;
    const postal = numberedBrand.test(numbers);
    const earlierNumber = street ? unexplainedStreetNumber(place) : /\d/u.test(place) && !calendarStreet.test(address);
    if (multiple || ((brand || earlierNumber) && (!house || afterStreet || postal))) return { uncertain: true };
    if (!place && (postal || explicitNumber.test(numbers)) && marked && !competing && !/^\s*[,;]/u.test(suffix)) {
      return comparison("", numbers.match(/\d+/u)[0]);
    }
    if (city || !place || afterStreet || postal) {
      if (marked || nextPoint?.number || competing || detail?.marker || detail?.uncertain) return { uncertain: true };
      if (locationDetail) return comparison(noun, numbers.match(/\d+/u)[0]);
      if (!right || (detail && !beforeAccess) || (beforeAccess && (postal || separatedNumber))) {
        return { heading: pickupLabel(noun, numbers) };
      }
      if (!beforeAccess) return { uncertain: true };
    }
    if (!house && (!right || (!anchored && openingHours.test(right) && !detail?.marker && !detail?.uncertain))) {
      return comparison(noun, numbers.match(/\d+/u)[0]);
    }
  }
  const single = kind && !earlier && !multiple;
  const dash = single && !match && /^\s*[–—-]\s*\d+(?=\s)/u.exec(suffix);
  if (dash && adjacentPickup(suffix.slice(dash[0].length), kind)) return { uncertain: true };
  let own;
  if (single && after && !openingHours.test(right)) {
    const [, marker, first] = after;
    const tail = suffix.slice(after[0].length);
    const spacedSlash = /^\s+\/\s+/u.exec(tail);
    const spacedDetail = spacedSlash && qualifier(tail.slice(spacedSlash[0].length))?.trim() === "";
    const pair = !spacedDetail && /^\s*\/\s*\d/u.test(tail);
    if (pair && !marker && match && possibleHouse) return { uncertain: true };
    const bound = !match || (possibleHouse && (marker || comma));
    if (bound && (pair ? marker : !secondaryNumber(first + tail, !!marker))) {
      const adjacent = !match && !marker && after[0].includes(":") && adjacentPickup(tail, kind);
      if (adjacent) return comparison(adjacent, first);
      if (distinctPickup(pickupAlternative(tail), kind, first)) return comparison(noun, first);
      if (!match && (!address || city || (civic && (marker || civic[1])))) own = first;
    }
  } else if (single && marked && !competing && (!match || (comma && possibleHouse))) {
    own = headingNumber.exec(numberText)?.[2];
  } else if (single && match && !comma && !after) {
    const first = numbers.match(/\d+/u)[0];
    if (distinctPickup(nextPoint, kind, first)) {
      if (possibleHouse && !(separatedNumber && competing)) return { uncertain: true };
      return comparison(noun, first);
    }
    if (possibleHouse && !separatedNumber && locationDetail && !detail?.marker) return { uncertain: true };
    if (!possibleHouse && !marked) own = first;
  } else if (single && !match && nextPoint?.kind === kind && nextPoint.standalone) {
    own = nextPoint.number;
  }
  const fallback = own && { bound: { first: own, kind, numbers: [] }, landmark: locationDetail };
  if (!match) {
    const civicEnd = /\d+(?:\p{L}|\/\d+)[,;]\s*$/u.exec(left);
    if (civicEnd && /[еє]/iu.test(civicEnd[0]) && /\d/u.test(left.slice(0, civicEnd.index))) return { uncertain: true };
    const compoundHouse = civicEnd && awaitsHouse(left.slice(0, civicEnd.index));
    if (!house && !compoundHouse && numberBeforePickup(left.replace(/[,;]\s*$/u, "")) &&
      (detail || locationDetail || !/\d/u.test(right))) return { uncertain: true };
    if (numberedBrand.test(left.replace(unmarkedHours, " ")) || (!compoundHouse && /[№#]\s*\d/u.test(left))) return;
    if (competing) return fallback || { uncertain: true };
    if (numberedAccess.test(right) && pickupBeforeAccess(right)) return;
    if (detail?.uncertain) return detail;
    if (detail?.marker) return { heading: pickupLabel(noun) + " " + detail.marker };
    if (detail || !right || landmark.test(right)) {
      if (/\d/u.test(left) && !house && !compoundHouse && !trailingHours.test(left) && !secondaryNumber(left)) {
        return { uncertain: true };
      }
      return { heading: pickupLabel(noun) };
    }
    if (unexplained) return { uncertain: true };
    return fallback;
  }
  if (beforeAccess && !house && !anchored) return { uncertain: true };

  const keepPrefix = street || /[№#]/u.test(place) || brand;
  const prefix = keepPrefix ? place.replace(/[),;:\s]+$/u, "") + ", " : "";
  if (!beforeAccess && (house || (comma && !anchored))) {
    if (comma && kind && nextPoint?.kind && nextPoint.kind !== kind) return { uncertain: true };
    if (detail?.marker) return { heading: prefix + pickupLabel(noun) + " " + detail.marker };
    if (house && !comma && !separatedNumber && detail) return { uncertain: true };
    if (comma && !house && /\d/u.test(place)) return { uncertain: true };
    if (comma && (detail || !right || landmark.test(right))) {
      return detail?.uncertain ? detail : { heading: pickupLabel(noun) };
    }
    if (!detail && unexplained && (comma || !competing)) return { uncertain: true };
  }
  const nested = /^\s*:/u.test(suffix) && /^\p{L}/u.test(right) && !explicitNumber.test(right) && namedPickup.test(right);
  const afterHouse = street && /\d$/u.test(place);
  if (afterHouse && !brand && !house && !comma && landmark.test(right)) {
    return comparison(noun, numbers.match(/\d+/u)[0]);
  }
  if (!description || competing || nested) {
    if (!comma && !house && (afterPlace || afterHouse || (competing && numberedBrand.test(numbers)))) {
      return { heading: prefix + numbers + " " + noun + (competing ? suffix : "") };
    }
    if (!comma && possibleHouse && !separatedNumber) return { uncertain: true };
    return fallback;
  }
  if (!numberedDetail && !dateOrMeasure(description) && !accessClause(description) && !detail) return fallback;
  const [details] = description.split(/(?<!\d):|:(?!\d)/u, 1);
  const next = competingPoint.exec(details) || detailAlternative.exec(details);
  const alternative = detail?.marker ?? (next && description.slice(next.index + next[0].length));
  const pickup = beforeAccess && house ? pickupLabel(noun, /^\d+/u.exec(description)[0]) : numbers + " " + noun;
  return { heading: prefix + pickup + (alternative ? ", " + alternative : "") };
};
const reversedPoint = new RegExp(
  String.raw`(^|[:(]|${pickupSeparator})\s*(${orderNumber.source}${alternatives})\s+` +
  String.raw`(${pickupNoun.source})(?=$|[\s:;,().])`, "giu");
const normalizeOrderPoints = (value) => value.replace(reversedPoint, (raw, separator, numbers, noun, index) => {
  const tail = value.slice(index + raw.length).trimStart();
  if (bankBranch.test(tail)) return raw;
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
const beforeLandmark = /^([^\d№#]*?)([1-9]\d{0,5})[\s,;]+([^\d№#]+)[№#]\s*\d/u;
const pointBeforeLandmark = (value, isOrderCity) => {
  const match = beforeLandmark.exec(value);
  if (!match) return;
  const [, prefix, first, detail] = match;
  const place = prefix.replace(/[,;:\s]+$/u, "");
  const name = locationName(detail);
  if (dateOrMeasure(value.slice(prefix.length)) || /^(?:поверх|[эе]таж)(?!\p{L})/iu.test(detail) ||
    namedPickup.test(detail) || brandOnly.test(name) || !locationNumberPrefix.test(name)) return;
  if (brandOnly.test(place)) return comparison("", first);
  if (place && /[,;]\s*$/u.test(prefix) && alternativeEnd.test(place)) return comparison(place, first);
  if (!place || isOrderCity?.(place) || (!namedPickup.test(value) && !awaitsHouse(place))) return { uncertain: true };
};
const orderHeading = (description, isOrderCity) => {
  // Split typed pairs before a tight slash can look like hours, then again for headings exposed by normalization.
  const unquoted = description.replace(/(["'])новая почта\1|«новая почта»/giu, " ")
    .replace(adjacentPickups, "$1, ");
  const described = pointBeforeLandmark(unquoted, isOrderCity) ?? separateDescribedPoint(unquoted, isOrderCity);
  if (described?.uncertain || described?.first) return described;
  const point = normalizedOrderHeading(described?.heading ?? unquoted, isOrderCity);
  return described?.bound ? { ...point, ...described } : point;
};
const normalizedOrderHeading = (heading, isOrderCity) => {
  const hours = leadingHours.exec(heading);
  const markedAfterHouse = isHouseNumber(hours) && explicitNumber.test(heading.slice(hours[0].length));
  const withoutHours = heading.replace(unmarkedHours, " ");
  const numbered = normalizeNumberedPickup(withoutHours);
  const value = normalizeOrderPoints(numbered.replace(adjacentPickups, "$1, "));
  let fallback = null;
  for (const { index, 1: label, 3: digits } of value.matchAll(branchNumber)) {
    const before = value.slice(0, index);
    const [intro] = value.slice(index).split(orderStreet, 1);
    const house = !label && !markedAfterHouse && (houseNumberPrefix.test(before) ||
      (houseBeforePoint.test(intro) && locationNumberPrefix.test(addressPrefix(before))));
    if (datedStreet.test(intro) || house) {
      fallback ??= digits;
      continue;
    }
    const afterAddress = fallback || orderStreet.test(before) || numberedAddress.test(before);
    if (label) {
      if (afterAddress) return warehouseHeading(value.slice(index), true);
      const point = warehouseHeading(value, true);
      if ((point.numbers.length > 1 || heading !== withoutHours) && !/\d/u.test(before) && isOrderCity?.(addressPrefix(before))) {
        point.heading = point.heading.slice(index);
      }
      return point;
    }
    if (!afterAddress) break;
    fallback = digits;
    break;
  }
  return fallback ? { heading: "", numbers: [], first: fallback } : warehouseHeading(value);
};
const warehouseLabel = /^(?:[\p{L}’'ʼ. -]+[,:]\s*)?(?:(?:нп|мобільне)\s+)?(відділення|отделение|поштомат|почтомат|пункт(?: видачі)?|нп|нова пошта)(?:\s*:)?\s*/iu;
const lockerLabel = /поштомат|почтомат/iu;
const branchLabel = /відділення|отделение/iu;
const pickupKind = (label) => lockerLabel.test(label) ? "locker" : branchLabel.test(label) ? "warehouse" : null;
const mixedPickupTypes = (value) => lockerLabel.test(value) && branchLabel.test(value);
const headingPrefix = String.raw`(?:[\p{L}’'ʼ. -]+[,:]\s*)?`;
const headingType = `(?:${branchLabel.source}|${lockerLabel.source})`;
const abbreviatedBranch = new RegExp(
  String.raw`(?<!\p{L})(?:відд\.?|отд\.?|від\.)(?:\s*${quotedBrand})?(?=\s*(?::\s*)?[\d№#(])`, "giu");
const brandBeforeType = new RegExp(String.raw`^(${headingPrefix})${headingBrand}\s+(?=${headingType}(?:$|[\s:№#]))`, "iu");
const brandAfterType = new RegExp(String.raw`^(${headingPrefix}${headingType})\s+${headingBrand}(?=$|[\s:№#])`, "iu");
const orderTitle = (value, isOrderCity) => {
  const intro = postalIntroduction.exec(value);
  if (intro && !namedPickup.test(value.slice(0, intro.index))) value = value.replace(postalIntroduction, "НП ");
  const expanded = value.replace(abbreviatedBranch, "відділення ")
    .replace(pickupAfterHours, (_, hours, noun) => hours + pickupLabel(noun));
  const hours = leadingHours.exec(expanded);
  if (!hours || namedPickup.test(hours[1])) return expanded;
  const rest = expanded.slice(hours[0].length);
  if (!rest && isHouseNumber(hours)) return "";
  if (!namedPickup.test(rest) && !explicitNumber.test(rest) && !numberedBrand.test(rest)) return;
  const place = addressPrefix(hours[1]).trim();
  return !place || isOrderCity?.(place) ? rest : expanded;
};
const unexplainedNumber = (part) => {
  const label = part.trim();
  return /\d/u.test(label) && !landmark.test(label) && qualifier(label)?.trim() !== "";
};
const unexplainedStreetNumber = (value) => {
  const street = orderStreet.exec(value);
  if (!street) return false;
  const [address, ...details] = value.slice(street.index + street[0].length).split(/[,;–—]/u);
  const house = /\p{L}\s+(?:[№#]\s*)?(?!\d+-ї\s)\d+(?:[- ]?\p{L}|\s*\/\s*\d+)?\.?\s+/u.exec(address);
  if (house) details.push(address.slice(house.index + house[0].length));
  let hasHouse = !!house || civicNumber.test(address.trimEnd());
  return details.some((part) => {
    if (/^\s*\d/u.test(part)) {
      if (hasHouse || !/^\s*\d+(?:[- ]?\p{L}|\/\d+)?\s*$/u.test(part)) return unexplainedNumber(part);
      hasHouse = true;
      return false;
    }
    const [label] = part.split(branchNumber, 1);
    const name = label.replace(/\d+\p{L}?\s*$/u, "");
    return /\p{L}/u.test(name) && !addressComponent.test(name) && unexplainedNumber(label);
  });
};
const unexplainedPickupNumber = (value, { heading, first }) => {
  // A later marker can hide the address prefix when the heading is normalized.
  if (first) return !namedPickup.test(value) && (dashedBrand.test(value) || unexplainedStreetNumber(value));
  const start = namedPickup.exec(heading)?.index ?? 0;
  if (numberBeforePickup(heading.slice(0, start))) return true;
  const [label] = heading.slice(start).split(orderStreet, 1);
  return unexplainedNumber(label) || unexplainedStreetNumber(heading);
};
const pickupOffice = /^(пункт)\s+(?:приймання[-–— ]видачі|при[её]ма[-–— ]выдачи)(?=$|[\s:№#(])/iu;
const bankLocker = /^(поштомат|почтомат)\s+(?:приватбанк|«приватбанк»|“приватбанк”|(["'])приватбанк\2)(?=$|[\s:№#(])/iu;
const directoryMarker = new RegExp(
  String.raw`(?<!\p{L})(?:${headingBrand}|${alternativeMarker}|номер|н\.)[\s,;:–—-]*(?:[№#]\s*)?\d`, "iu");
const building = String.raw`(?:буд(?:инок)?|д(?:ім|ом)?)\.?\s*`;
const buildingLabel = new RegExp(String.raw`(?:^|[\s,;])${building}$`, "iu");
const directoryDate = new RegExp(String.raw`^(${orderStreet.source}\s*)(?=${streetDate})\d+(?:-го)?\s+`, "iu");
const directoryOrdinal = String.raw`(?:\d+-го|(?:\p{L}+\s+)?\d+-ї)\s+(?!${orderBrand.source}(?!\p{L}))\p{L}`;
const numberedStreet = new RegExp(
  String.raw`^(?=\p{L})(?!буд)${orderStreet.source}\s*(?:${streetAnniversary}|${directoryOrdinal})` +
  String.raw`[\p{L}’'ʼ.\s-]*,\s*(?:${building})?(?:[№#]\s*)?\d`, "iu");
const directoryHouse = /^([\p{L}’'ʼ.,;\s-]+)([№#]\s*)?\d+(?:(?:\s*\/\s*|-)\d+)?(?:[- ]?\p{L})?\.?(?=$|[\s,;])/u;
const directoryHousePrefix = (prefix, marked) => {
  if (buildingLabel.test(prefix)) return true;
  if (marked && (orderStreet.exec(prefix)?.index !== 0 || /[,;]\s*\S/u.test(prefix))) return false;
  const parts = prefix.trimEnd().split(/[,;]/u);
  const inline = parts.at(-1).trim();
  const street = (inline || parts.at(-2) || "").replace(/\.\s*/gu, " ").trim();
  if (!/\p{L}/u.test(street)) return false;
  if (!inline && !marked) return (parts.length === 2 && prefix.includes(",")) || hasStreetType(street);
  // Without a clear house boundary, another word can introduce a numbered landmark.
  return /^\S+\s+\S+$/u.test(street) && hasStreetType(street);
};
const directoryUnit = (text) => {
  if (qualifiers.some((pattern) => pattern.exec(text)?.[0] === text)) return true;
  const label = /^(\p{L}+\.?)\s*(?:[№#]\s*)?\d+\p{L}?$/u.exec(text)?.[1];
  return label && addressComponent.test(label) && !buildingLabel.test(label);
};
const directoryDetail = (text) => !/[\d№#]/u.test(text) || directoryUnit(text);
const directoryAddress = (address, separated) => {
  if (namedPickup.test(address) || directoryMarker.test(address)) return false;
  const note = separated && /\s*\(([^()]*)\)$/u.exec(address);
  if (note) {
    if (!directoryDetail(note[1].trim())) return false;
    address = address.slice(0, note.index);
  }
  const street = orderStreet.exec(address)?.index === 0;
  if (!separated && !street) return false;
  if (directoryDate.test(address)) address = address.replace(directoryDate, "$1");
  else if (numberedStreet.test(address)) address = address.replace(/\d+[- ]/u, "");
  if (!/[\d№#]/u.test(address)) return street;
  const house = directoryHouse.exec(address);
  if (!house || !directoryHousePrefix(house[1], house[2])) return false;
  const [attached, ...details] = address.slice(house[0].length).split(/[,;]/u).map((part) => part.trim());
  return (!attached || (!/[№#]/u.test(attached) && directoryUnit(attached))) &&
    details.every((detail) => directoryDetail(detail) && (street || orderStreet.exec(detail)?.index !== 0));
};
const directoryTitle = (value) => {
  const match = pickupOffice.exec(value) ?? bankLocker.exec(value);
  if (!match) return value;
  const [label, noun] = match;
  const tail = value.slice(label.length).trimStart();
  const suffix = tail.replace(/^:\s*/u, "");
  const rest = (qualifier(suffix) ?? suffix).trimStart();
  if (!rest) return noun;
  if (headingNumber.test(rest)) return noun + " " + rest;
  const address = rest.replace(/^:\s*/u, "").replace(/^пл\.\s*/iu, "площа ");
  if (directoryAddress(address, tail.startsWith(":") || rest.startsWith(":"))) return noun;
};
const warehousePoint = (description, ordered, isOrderCity, deliveryType) => {
  const value = directoryTitle(description);
  if (value === undefined) return { uncertain: true };
  const title = ordered ? orderTitle(value, isOrderCity) : value;
  if (title === undefined) return { uncertain: true };
  const normalized = title.replace(brandBeforeType, "$1")
    .replace(/(["'])нова пошта\1|«нова пошта»/giu, " ")
    .replace(/^(\d+)-ше\s+відділення(?=$|[\s:;,().])/iu, "Відділення №$1");
  const parsed = ordered ? orderHeading(normalized, isOrderCity) : warehouseHeading(normalized.replace(brandAfterType, "$1"));
  if (parsed.uncertain) return parsed;
  const { heading, numbers, first, bound } = parsed;
  if (ordered && deliveryType !== "courier" && !bound && unexplainedPickupNumber(normalized, parsed)) {
    return { uncertain: true };
  }
  if (ordered && title && !first && allDay.test(value)) {
    const labels = title.replace(pickupNames, (noun) => pickupLabel(noun));
    if (mixedPickupTypes(labels) || !namedPickup.test(title)) return { uncertain: true };
  }
  const [prefix = "", label] = warehouseLabel.exec(heading) ?? [];
  const kind = pickupKind(label);
  const text = heading.slice(prefix.length);
  const match = /^[№#]?\s*([1-9]\d{0,5})(?=$|[\s;,.()])/u.exec(text);
  if (bound) {
    const lostType = first === bound.first && (!kind || match?.[1] !== first);
    const displaced = parsed.landmark && (first !== bound.first || kind !== bound.kind);
    if (!first || lostType || displaced) return bound;
  }
  if (mixedPickupTypes(heading)) {
    const point = { first, numbers, ambiguous: true };
    if (ordered && match?.[1] === first) point.kind = kind;
    return point;
  }
  return { first, numbers, kind: !text || match ? kind : null, branch: match?.[1] };
};

const redirectLabel = /^переадресовано[ .!?…]*$/iu;
const deliveryBranch = /(?<!\p{L})до відділення\s*[-–—№#]\s*([1-9]\d{0,5})(?![\p{L}\d])/giu;
const differentDeliveryBranch = (label, branch) => {
  if (!branch) return false;
  for (const [, number] of label.matchAll(deliveryBranch)) {
    if (number !== branch) return true;
  }
  return false;
};

// Only complete contradictions can hold a poll. A separate transfer clause may describe a different recipient.
const shipmentConflicts = [
  /^(?:(?:відправлення|посилку)(?: .+)? )?(?:не ?прийнято(?: до відправки)?|не передано)$/iu,
  /^(?:але )?(?:ще )?(?:не нада(?:в|но) до відправки|очікуємо передачі відправлення|накладну анульовано|відхилено)$/iu,
  /^не принято к отправке$/iu,
  /^(?:(?:shipment|parcel) (?:was )?)?(?:not (?:yet )?accepted|awaiting handover|not handed over|accepted in part)$/iu,
  /^(?:(?:відправлення|посилку) )?(?:(?:отримано|прийнято) )?(?:частково|не повністю)$/iu,
  /^(?:(?:відправлення|посилку) )?частково (?:отримано|прийнято)$/iu,
  /(?:^| )лише частин[ау] відправлення$/iu,
  /^(?:(?:одержувач|отримувач|клієнт) )?(?:відмов(?:ився|илася|ивсь)(?: від отримання)?|відмова від отримання)$/iu,
  /^(?:(?:відправлення|посилку|частину посилки) )?(?:частково )?поверн(?:ено|уто)(?: відправнику)?$/iu,
  /^(?:(?:часткове )?повернення(?: товару| відправнику)?|прийнято до повернення|відправлення отримано після повернення)$/iu,
];
const receiptConflicts = [
  /^(?:(?:відправлення|посилку) )?не отримано(?: (?:відправником|одержувачем|отримувачем))?$/iu,
  /^(?:(?:відправлення|посилку) )?отримано (?:відправником|невідомо ким)$/iu,
  /^(?:прибув (?:у|на) відділення|відправлення у відділенні)$/iu,
  /^(?:прибуло у відділення|прибув на відділення \(завантажено в поштомат\))$/iu,
  /^(?:відправлення )?очікує (?:на )?(?:отримувача|одержувача|отримання|видачу)$/iu,
];
const statusDate = /(?:до )?(?:\d{1,2}\.\d{1,2}\.\d{4}|\d{1,2}-\d{1,2}-\d{4}|\d{4}-\d{2}-\d{2})(?:,? \d{1,2}:\d{2}(?::\d{2})?)?/u;
const trailingTime = new RegExp(
  String.raw`(?<=[\p{L})]) ?(?:${statusDate.source}|\( ?${statusDate.source} ?\)) ?(?=$|[.,;!?…])`, "giu");
const statusLabel = (value) => typeof value === "string" ? value.trim().replace(/\s+/gu, " ").replace(trailingTime, "") : "";
const statusConflict = (label, receipt) => label.split(/[,;!?…]+|(?<=\S\S)\.+/u).some((part) => {
  const clause = part.trim();
  return shipmentConflicts.some((rule) => rule.test(clause)) ||
    (receipt && receiptConflicts.some((rule) => rule.test(clause)));
});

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

const replacementHelp = "Для заміни вкажи місце, кількість посилок і нову ТТН, наприклад 📦🔁 1/2 номер.";
const replies = {
  shippedHold: "ТТН не змінено. У статусі «Відправлено» повторна перевірка комплектації недоступна. " +
    "Звір номер ТТН і дані отримувача з менеджером та перевізником. Не змінюй статус заради заміни ТТН.",
  packing: "Звір кількість посилок і позиції з підтвердженим пакуванням у картці замовлення. Кожна ТТН належить одній посилці.",
  repacked: (slot) => `Пакування змінилося після відхилення ТТН. Надішли 📦➖ ${slot} і підтвердь звільнення місця №${slot}. ` +
    "Потім додай нову ТТН за поточним пакуванням.",
  invalid: "Для реєстрації вкажи 14 цифр ТТН після 📦. Для кількох посилок напиши 📦 1/2 номер. " +
    replacementHelp + " Щоб підтвердити зміну, скопіюй рядок 📦👍 з усіма 15 цифрами.",
  invalidPositions: "Після двокрапки вкажи номери позицій або діапазони, наприклад «: 1-4, 7».",
  denied: "Змінювати ТТН можуть лише адміністратори групи.",
  closed: "Замовлення закрите. ТТН не змінено.",
  inactive: "Спершу встанови активний статус замовлення. Якщо клієнт підтвердив замовлення, напиши 👌, а потім додай ТТН.",
  occupied: "Місце зайняте. " + replacementHelp,
  conflict: "Кількість посилок не збігається. Щоб змінити її, вкажи нову кількість після 📦🔢, наприклад 📦🔢 3.",
  used: "Ця ТТН вже зареєстрована. Знайди номер у пошуку групи. Якщо прив’язка помилкова й замовлення ще не виконане, " +
    "вкажи під тим замовленням місце посилки, наприклад 📦➖ 1 для першої, і підтвердь вилучення.",
  absent: "Немає такої посилки. Перевір місце й номер ТТН.",
  rejectedNumber: "Цю ТТН відхилено. Вкажи інший номер для цієї посилки.",
  clearReservation: (slot) => `Скасувати очікування нової ТТН для посилки №${slot}?`,
  reservation: (slot) => `№${slot} (очікує ТТН)`,
  same: "Кількість посилок не змінилася.",
  blocked: "Підтвердити одержувача через 📦🔍 можна лише за браку даних або неоднозначного написання без явних суперечностей.",
  running: "Автоматичні зміни статусу для цього замовлення вже дозволені.",
  resume: "Дозволити автоматичну зміну статусу після наступної перевірки всіх ТТН?",
  resumed: "Автоматичні зміни статусу дозволено. ТТН не змінено.",
  verified: "Прив’язку вже підтверджено.",
  stale: "Підтвердження недійсне. Перевір дані та надішли команду ще раз.",
  progress: (count, total) => `📦 Зареєстровано ТТН: ${count}/${total}. Надсилай окреме 📦 лише для ручної зміни статусу на «Відправлено».`,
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
  confirm: (summary, token) => `${summary}\nЩоб підтвердити, надішли цей рядок протягом 10 хвилин.\n` +
    `📦👍 ${Number("0x" + token).toString().padStart(15, "0")}`,
  confirmed: "Прив’язку ТТН підтверджено. Видачу перевірить бот.",
};

module.exports = {
  ttnLabel, ttnAttemptLabel, ttnWord, replies, positionList, novaName, cityPrefix, isCityLabel, regionName, regions,
  warehousePoint, spellingVariant, statusLabel, redirectLabel, differentDeliveryBranch, statusConflict,
};
