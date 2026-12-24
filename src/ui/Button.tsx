import type { ComponentProps } from "react";

type ButtonProps = ComponentProps<"button"> & {
  variant?: "plain" | "tinted" | "filled" | "destructive";
  size?: "sm" | "md";
};
export function Button({ variant = "plain", size, className, ...props }: ButtonProps) {
  const tone = { plain: "", tinted: "btn btn-outline", filled: "btn btn-primary", destructive: "btn btn-outline btn-danger" };
  const classes = [tone[variant], size === "sm" && "btn-sm", className].filter(Boolean).join(" ");
  return <button type="button" className={classes || undefined} {...props} />;
}

export function IconButton(props: ButtonProps & { "aria-label": string }) {
  return <Button {...props} />;
}
