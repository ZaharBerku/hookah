// Each value follows the slot's CSS width (page padding, grid gaps and columns) at every breakpoint.
export const IMAGE_SIZES = {
  catalogGrid:
    "(max-width: 481px) calc(50vw - 34px), (max-width: 631px) calc(33.33vw - 29px), (max-width: 767px) calc(25vw - 26px), 18.4375rem",
  catalogLarge: "(max-width: 767px) calc(100vw - 66px), 18.4375rem",
  catalogList: "(max-width: 767px) 6rem, 18.4375rem",
  productRow:
    "(max-width: 479px) calc(50vw - 24px), (max-width: 657px) calc(33.33vw - 21px), (max-width: 767px) 12.375rem, (max-width: 979px) calc(33.33vw - 24px), (max-width: 1239px) calc(25vw - 23px), 287px",
  galleryMain:
    "(max-width: 607px) calc(100vw - 32px), (max-width: 767px) 576px, 390px",
  gallerySingle:
    "(max-width: 607px) calc(100vw - 32px), (max-width: 767px) 576px, 450px",
  galleryThumb:
    "(max-width: 607px) calc(33.33vw - 17px), (max-width: 767px) 186px, (max-width: 779px) 49px, 167px",
  articleCard:
    "(min-width: 1240px) 382px, (min-width: 1024px) calc(33.33vw - 32px), (min-width: 640px) calc(50vw - 32px), calc(100vw - 32px)",
  articleCover: "(min-width: 800px) 768px, calc(100vw - 32px)",
  cartItem: "(min-width: 768px) 128px, 64px"
} as const;
