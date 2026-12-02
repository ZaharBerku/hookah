import { Button } from "@/componets/atoms/Button";
import { FC, ReactNode } from "react";

interface SocialButtonProps {
  icon?: ReactNode;
  href: string;
  label: string;
}

const SocialButton: FC<SocialButtonProps> = ({ icon: Icon, href, label }) => {
  return (
    <Button
      as={"link"}
      href={href}
      aria-label={label}
      className="!w-7 !h-7 rounded-full bg-white group hover:bg-primary-hover"
      color="transparent"
    >
      {Icon}
    </Button>
  );
};

export { SocialButton };
