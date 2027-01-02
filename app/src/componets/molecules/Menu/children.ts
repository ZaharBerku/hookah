import type { NavListType } from "@/utils/types";

export const MENU_CHILD_LIMIT = 4;

const PARENT_ONLY_BRANDS = new Set([
  "/accessory/inshi-aksesuary-dlia-kalianu/embery",
  "/accessory/inshi-aksesuary-dlia-kalianu/gramm",
  "/accessory/inshi-aksesuary-dlia-kalianu/hornet",
  "/accessory/inshi-aksesuary-dlia-kalianu/lavart",
  "/accessory/kalaudi/yahya",
  "/accessory/koshyky-dlia-vuhillia/hornet",
  "/accessory/koshyky-dlia-vuhillia/storm",
  "/accessory/koshyky-dlia-vuhillia/yahya",
  "/accessory/kovpaky-dlia-kalianu/embery",
  "/accessory/kovpaky-dlia-kalianu/hornet",
  "/accessory/kovpaky-dlia-kalianu/storm",
  "/accessory/kovpaky-dlia-kalianu/tenarat",
  "/accessory/mundshtuki/embery",
  "/accessory/personalni-mundshtuki/gusto-bowls",
  "/accessory/personalni-mundshtuki/lavart",
  "/accessory/personalni-mundshtuki/yahya",
  "/accessory/pidsvitky-dlia-kalianu/hornet",
  "/accessory/pidsvitky-dlia-kalianu/yahya",
  "/accessory/rozpaliuvachi-dlia-vuhillia/boko",
  "/accessory/rozpaliuvachi-dlia-vuhillia/embery",
  "/accessory/rozpaliuvachi-dlia-vuhillia/hornet",
  "/accessory/rozpaliuvachi-dlia-vuhillia/yahya",
  "/accessory/shchitky-ta-ochyshchuvachi/aroma",
  "/accessory/shchitky-ta-ochyshchuvachi/hornet",
  "/accessory/shchitky-ta-ochyshchuvachi/schmand-weg",
  "/accessory/shchitky-ta-ochyshchuvachi/yahya",
  "/accessory/shhipczi/embery",
  "/accessory/shhipczi/gramm",
  "/accessory/shhipczi/yahya",
  "/accessory/shlangi/hornet",
  "/accessory/shlangi/kaya",
  "/accessory/shyla-dlia-kalianu/hornet",
  "/accessory/shyla-dlia-kalianu/yahya",
  "/accessory/sumky-dlia-kalianu/embery",
  "/accessory/sumky-dlia-kalianu/hornet",
  "/accessory/sumky-dlia-kalianu/karma",
  "/accessory/sumky-dlia-kalianu/yahya",
  "/accessory/tarilki/embery",
  "/accessory/tarilki/karma",
  "/accessory/tarilki/kaya",
  "/accessory/ushhilnyuvachi/hornet",
  "/accessory/ushhilnyuvachi/storm",
  "/accessory/vydelky-dlia-tiutiunu/aroma",
  "/accessory/vydelky-dlia-tiutiunu/embery",
  "/accessory/vydelky-dlia-tiutiunu/gramm",
  "/accessory/vydelky-dlia-tiutiunu/hornet",
  "/coal/gorihove/gresco",
  "/coal/kokosove/escobar",
  "/coal/kokosove/gorilla"
]);

// Limit first so removing a link never promotes an unreviewed brand.
export const visibleMenuChildren = (children: NavListType[]) =>
  children
    .slice(0, MENU_CHILD_LIMIT)
    .filter(({ link }) => !PARENT_ONLY_BRANDS.has(link));
