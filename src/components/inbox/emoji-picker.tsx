"use client";

import type { RefObject } from "react";
import { useTranslations } from "next-intl";
import { Smile } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

// A short list for customer chats rather than a 300KB emoji library; the
// operating system's own picker still covers everything else.
const EMOJI_GROUPS = [
  {
    id: "smileys",
    emojis: "😀 😃 😄 😁 😊 🙂 😉 😍 🥰 😘 😎 🤩 🥳 😂 🤣 😅 😇 🤗 🤔 😌 😢 😭 😮 😔 🙈",
  },
  {
    id: "gestures",
    emojis: "👍 👎 👌 🙏 👏 🙌 🤝 👋 ✌️ 🤞 💪 👉 👆 👇 ✋ 🫶",
  },
  {
    id: "hearts",
    emojis: "❤️ 🧡 💛 💚 💙 💜 🤍 🖤 💕 💖 ✨ ⭐ 🌟 🔥 💯 🎉 🎊 🎁 🎂 💐 🌸 🌹",
  },
  {
    id: "shopping",
    emojis: "💍 💎 👑 🛍️ 🛒 📦 🚚 💳 💰 🏷️ 🧾 🏬 📍 📞 📱 📷 📅 ⏰ ⏳ ✅ ❌ ❗ ❓ ➡️ 🔗",
  },
].map((group) => ({ ...group, emojis: group.emojis.split(" ") }));

interface EmojiPickerProps {
  onPick: (emoji: string) => void;
  disabled?: boolean;
  /** Gets focus back on close, ready to keep typing. */
  returnFocusTo: RefObject<HTMLTextAreaElement | null>;
  className?: string;
}

export function EmojiPicker({ onPick, disabled, returnFocusTo, className }: EmojiPickerProps) {
  const t = useTranslations("Inbox.emojiPicker");
  return (
    <Popover>
      <PopoverTrigger
        disabled={disabled}
        aria-label={t("title")}
        title={t("title")}
        className={className}
      >
        <Smile className="h-4 w-4" />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        finalFocus={returnFocusTo}
        aria-label={t("title")}
        className="max-h-72 w-72 overflow-y-auto"
      >
        {EMOJI_GROUPS.map(({ id, emojis }) => (
          <div key={id}>
            <p className="mb-1 px-1 text-xs font-medium text-muted-foreground">{t(id)}</p>
            <div className="grid grid-cols-8">
              {emojis.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => onPick(emoji)}
                  className="flex h-8 items-center justify-center rounded-md text-lg leading-none hover:bg-muted"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
