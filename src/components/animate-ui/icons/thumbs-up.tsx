'use client';

import { motion, type Variants } from 'motion/react';

import {
  getVariants,
  useAnimateIconContext,
  IconWrapper,
  type IconProps,
} from '@animate-ui/react/icons';

type ThumbsUpProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: {
      initial: { y: 0, rotate: 0 },
      animate: { y: [0, -2, 0], rotate: [0, -12, 0], transition: { duration: 0.5, ease: 'easeInOut' } },
    },
  } satisfies Record<string, Variants>,
} as const;

// Desenho do Lucide (ver LUCIDE-LICENSE).
function IconComponent({ size, ...props }: ThumbsUpProps) {
  const { controls } = useAnimateIconContext();
  const variants = getVariants(animations);

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      variants={variants.group}
      initial="initial"
      animate={controls}
      {...props}
    >
      <motion.path d="M7 10v12" />
      <motion.path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
    </motion.svg>
  );
}

function ThumbsUp(props: ThumbsUpProps) {
  return <IconWrapper icon={IconComponent} {...props} />;
}

export { animations, ThumbsUp, type ThumbsUpProps };
