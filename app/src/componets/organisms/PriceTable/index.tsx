import { FC } from "react";

import type { PriceRow } from "@/utils/catalog/priceTable";
import Link from "@/utils/navigation/link";

interface PriceTableProps {
  caption: string;
  productLabel: string;
  priceLabel: string;
  rows: PriceRow[];
  formatPrice: (price: number) => string;
}

const PriceTable: FC<PriceTableProps> = ({
  caption,
  productLabel,
  priceLabel,
  rows,
  formatPrice
}) => {
  if (!rows.length) return null;
  return (
    <div className="w-full overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm font-normal leading-relaxed text-black text-opacity-70">
        <caption className="mb-4 text-left text-base-lg font-bold text-black">
          {caption}
        </caption>
        <thead>
          <tr className="border-b border-light text-black">
            <th scope="col" className="py-2 pr-4 font-bold">
              {productLabel}
            </th>
            <th scope="col" className="py-2 font-bold text-right">
              {priceLabel}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ name, href, price }) => (
            <tr key={href} className="border-b border-light">
              <td className="py-2 pr-4">
                <Link href={href} className="underline">
                  {name}
                </Link>
              </td>
              <td className="py-2 text-right whitespace-nowrap">
                {formatPrice(price)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export { PriceTable };
