import { Button } from "@/componets/atoms/Button";
import { Icon } from "@/componets/atoms/Icon";
import { List } from "@/componets/atoms/List";
import clsx from "clsx";
import { FC } from "react";

import Link from "@/utils/navigation/link";

interface DropdownMenuProps {
  list: string[];
  label: string;
  classes?: any;
}

const DropdownMenu: FC<DropdownMenuProps> = ({ list, label, classes }) => {
  return (
    <div className={clsx("relate w-full", classes?.wrapper)}>
      <Button
        color="transparent"
        icons={{
          iconRight: (
            <Icon type="ChevronDownIcon" className="w-4 h-4 fill-black" />
          )
        }}
        full
        className={classes?.trigger}
      >
        {label}
      </Button>
      <List className="absolute top-[calc(100%+5px)] w-full">
        {list.map((item, index) => {
          const [label, link] = item.split("+");
          return (
            <List.Item key={index}>
              <Link href={`/${link}`}>{label}</Link>
            </List.Item>
          );
        })}
      </List>
    </div>
  );
};

export { DropdownMenu };
