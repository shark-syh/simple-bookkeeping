package com.jianzhang.app.autobook;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Parses the notification content posted by WeChat's payment and receipt services.
 * Pure Java so the same code can be covered by JVM unit tests.
 *
 * WeChat does not publish a stable notification schema. Depending on the payment
 * scenario the amount can follow "已支付", "实付", "使用零钱支付", "支付总额", a
 * currency symbol, etc. The parser therefore:
 *
 * 1. verifies that the notification comes from a trusted WeChat service title;
 * 2. handles receipts and refunds before looking for an outgoing payment;
 * 3. rejects pending, failed, incoming and marketing messages; and
 * 4. tries explicit payment fields first, then broader amount templates.
 */
public final class WechatNotificationParser {
    public static final String DIRECTION_EXPENSE = "expense";
    public static final String DIRECTION_INCOME = "income";
    public static final String KIND_PAYMENT = "payment";
    public static final String KIND_RECEIPT = "receipt";
    public static final String KIND_REFUND = "refund";

    private static final String AMOUNT = "(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]{1,2})?";
    private static final String AMOUNT_END = "(?![0-9.,])";

    private static final Pattern GROUP_MARKER = Pattern.compile("\\[(\\d{1,4})条\\]");
    private static final Pattern EXPENSE_REFUND_PATTERN = Pattern.compile(
            "(?:已退款|退款到账|退款成功)[：:\\s]*(?:[¥￥]|人民币)?\\s*(" + AMOUNT + ")" + AMOUNT_END);
    private static final Pattern RECEIPT_PATTERN = Pattern.compile(
            "(?:收款到账|已收款|收款成功|到账成功)[：:\\s]*(?:[¥￥]|人民币)?\\s*(" + AMOUNT + ")" + AMOUNT_END);
    private static final long MAX_AMOUNT_FEN = 999_999_999_999L;

    private static final String[] NON_EXPENSE_WORDS = {
            "退款", "退回", "已退款", "收到一笔", "已收到",
            "转入", "入账", "返现", "提现", "充值", "还款",
            "待支付", "未支付", "支付失败", "付款失败", "交易关闭", "已取消", "取消支付",
            "待收款", "收款到账", "已收款", "收款成功"
    };

    private static final String[] BROAD_SKIP_WORDS = {
            "待支付", "未支付", "支付失败", "付款失败", "优惠券", "领取", "抽奖", "积分",
            "活动", "优惠", "立减", "满减", "收款码", "收款到账", "已收款", "收款成功",
            "退款", "退回", "转入", "入账", "返现", "提现", "充值", "还款", "转账", "红包"
    };

    private static final String[] SUCCESS_WORDS = {
            "已支付", "支付成功", "付款成功", "交易成功", "消费成功", "扣款成功",
            "已付款", "成功付款", "成功支付", "付款金额", "支付金额", "消费金额",
            "扣款金额", "实付", "支出", "已成功付款", "已成功支付",
            "使用零钱支付", "零钱支付", "支付完成", "付款完成", "交易完成",
            "转账成功", "已转账", "发了一个红包", "发出红包", "已发红包", "发红包"
    };

    private static final Pattern[] INCOME_PATTERNS = new Pattern[] {
            Pattern.compile("(?:领取了|已领取|抢到|领到|收到)[^。\\n]{0,16}(?:红包|转账)"),
            Pattern.compile("(?:红包|转账)(?:已存入|到账)"),
            Pattern.compile("(?:向你|给你)(?:转账|付款|支付)"),
            Pattern.compile("(?:收到|入账)[^。\\n]{0,10}(?:转账|红包)"),
            Pattern.compile("(?:给你|发给你)[^。\\n]{0,12}(?:红包|转账)")
    };

    private static final Pattern OUTGOING_PAYMENT = Pattern.compile(
            "(?:向|给).{1,30}?(?:付款|支付|转账)|付款给.{1,30}?|转账给.{1,30}?"
    );
    private static final Pattern SUCCESS_PAYMENT = Pattern.compile(
            "(?:已成功|成功).{0,30}?(?:付款|支付|转账)"
    );
    private static final Pattern ORDER_NUMBER_PATTERN = Pattern.compile(
            "(?i)(?:订单尾号|订单号|交易号|流水号|订单编号|商户订单号)[：:\\s]*[0-9A-Za-z-]{3,}"
    );

    private static final Pattern[] AMOUNT_PATTERNS = new Pattern[] {
            Pattern.compile("(?:支付总额|付款金额|支付金额|交易金额|订单金额|实付金额|实付|消费金额|扣款金额)[：:\\s]*[¥￥]?\\s*(" + AMOUNT + ")" + AMOUNT_END),
            Pattern.compile("(?:已支付|支付成功|付款成功|交易成功|消费成功|扣款成功|已付款|成功付款|成功支付|使用零钱支付|零钱支付|支付完成|付款完成|交易完成|已成功付款|已成功支付|转账成功|已转账|发了一个红包|发出红包|已发红包|付款给)[^0-9]{0,12}?(" + AMOUNT + ")" + AMOUNT_END),
            Pattern.compile("(?:向|给)[^0-9]{1,30}?(?:付款|支付|转账)[^0-9]{0,10}?(" + AMOUNT + ")" + AMOUNT_END),
            Pattern.compile("(" + AMOUNT + ")\\s*元\\s*(?:的)?(?:支出|消费|付款|支付|扣款)"),
            Pattern.compile("(?:金额|扣款|转账|红包)[：:\\s]*[¥￥]?\\s*(" + AMOUNT + ")" + AMOUNT_END),
            Pattern.compile("[¥￥]\\s*(" + AMOUNT + ")" + AMOUNT_END),
            Pattern.compile("(" + AMOUNT + ")\\s*元")
    };

    private WechatNotificationParser() {}

    public static final class Parsed {
        public final String direction;
        public final String kind;
        public final long amountFen;
        public final int count;
        final String contentSignature;

        Parsed(String direction, String kind, long amountFen, int count, String contentSignature) {
            this.direction = direction;
            this.kind = kind;
            this.amountFen = amountFen;
            this.count = count;
            this.contentSignature = contentSignature;
        }
    }

    /**
     * @param rawTitle notification title, typically "微信支付" or "微信收款助手"
     * @param rawText notification body or the combined text fields of one notification,
     *                including collapsed group prefixes such as "[2条]微信支付: 已支付¥0.30"
     * @return parsed payment/receipt/refund, or null when the notification is not a
     *         recognized WeChat money-movement notification
     */
    public static Parsed parse(String rawTitle, String rawText) {
        if (rawText == null || rawTitle == null) {
            return null;
        }
        int count = notificationCount(rawTitle, rawText);
        String title = clean(rawTitle);
        String body = clean(rawText);
        if (title.isEmpty() || body.isEmpty()) {
            return null;
        }
        if (body.contains("内容已隐藏") || body.contains("已隐藏")) {
            return null;
        }
        if (!isTrustedTitle(title)) {
            return null;
        }

        String compactTitle = compact(title);
        String compactBody = compact(body);
        String compactCombined = compactTitle + compactBody;
        String spacedCombined = title + " " + body;
        // Group counters such as "[2条]" describe how many notifications are
        // bundled, not which transaction this is. Keep them out of the
        // deduplication signature; whitespace and marker noise are already
        // removed by clean()/compact().
        String signature = compactTitle + "|" + compactBody;

        // Incoming money is classified before the expense blacklist. Otherwise a
        // refund such as "已退款¥10.00" would be rejected as a non-expense and lost.
        Matcher refund = EXPENSE_REFUND_PATTERN.matcher(spacedCombined);
        if (refund.find()) {
            long amount = parseAmountFen(refund.group(1));
            return amount > 0 ? new Parsed(DIRECTION_INCOME, KIND_REFUND, amount, count, signature) : null;
        }

        Matcher receipt = RECEIPT_PATTERN.matcher(spacedCombined);
        if (receipt.find()) {
            long amount = parseAmountFen(receipt.group(1));
            return amount > 0 ? new Parsed(DIRECTION_INCOME, KIND_RECEIPT, amount, count, signature) : null;
        }

        if (containsAny(compactCombined, NON_EXPENSE_WORDS)) {
            return null;
        }
        if (containsIncomePattern(compactCombined)) {
            return null;
        }

        BigDecimal amount = extractAmount(stripOrderNumbers(compactCombined));
        if (amount == null || amount.compareTo(BigDecimal.ZERO) <= 0) {
            return null;
        }

        boolean success = containsAny(compactBody, SUCCESS_WORDS)
                || containsAny(compactTitle, SUCCESS_WORDS)
                || OUTGOING_PAYMENT.matcher(compactBody).find()
                || SUCCESS_PAYMENT.matcher(compactBody).find();
        boolean broadWechat = (compactTitle.contains("微信支付")
                    || compactTitle.contains("微信支付助手")
                    || "微信".equals(compactTitle))
                && !containsAny(compactCombined, BROAD_SKIP_WORDS);
        if (!success && !broadWechat) {
            return null;
        }

        long amountFen = toAmountFen(amount);
        if (amountFen <= 0) {
            return null;
        }
        return new Parsed(DIRECTION_EXPENSE, KIND_PAYMENT, amountFen, count, signature);
    }

    /**
     * Only WeChat's own payment/receipt surfaces may create ledger entries. In
     * particular, a chat from contact "张三" that quotes a payment sentence must
     * not be accepted just because its body contains "微信支付".
     */
    private static boolean isTrustedTitle(String title) {
        return title.contains("微信支付")
                || title.contains("微信收款助手")
                || title.contains("支付助手")
                || "服务通知".equals(title)
                || "微信".equals(title);
    }

    private static int notificationCount(String rawTitle, String rawText) {
        int count = 1;
        count = Math.max(count, maxMarker(rawTitle));
        count = Math.max(count, maxMarker(rawText));
        return count;
    }

    private static int maxMarker(String value) {
        if (value == null) {
            return 1;
        }
        int count = 1;
        Matcher marker = GROUP_MARKER.matcher(value);
        while (marker.find()) {
            count = Math.max(count, parseCount(marker.group(1)));
        }
        return count;
    }

    private static String clean(String value) {
        if (value == null) {
            return "";
        }
        return value.replace('\u00A0', ' ')
                .replace("\u200B", "")
                .replace("\u200C", "")
                .replace("\uFEFF", "")
                .replaceAll("\\[\\d{1,4}条\\]", " ")
                .replaceAll("\\s+", " ")
                .trim();
    }

    private static String compact(String value) {
        return value == null ? "" : value.replaceAll("\\s+", "");
    }

    private static int parseCount(String raw) {
        try {
            int value = Integer.parseInt(raw);
            return value < 1 ? 1 : Math.min(value, 9999);
        } catch (NumberFormatException e) {
            return 1;
        }
    }

    private static boolean containsIncomePattern(String text) {
        for (Pattern pattern : INCOME_PATTERNS) {
            if (pattern.matcher(text).find()) {
                return true;
            }
        }
        return false;
    }

    private static String stripOrderNumbers(String text) {
        return ORDER_NUMBER_PATTERN.matcher(text).replaceAll(" ");
    }

    private static BigDecimal extractAmount(String text) {
        for (Pattern pattern : AMOUNT_PATTERNS) {
            Matcher matcher = pattern.matcher(text);
            if (!matcher.find()) {
                continue;
            }
            String raw = matcher.group(1);
            if (raw == null || raw.isEmpty()) {
                continue;
            }
            try {
                BigDecimal value = new BigDecimal(raw.replace(",", ""));
                if (value.compareTo(BigDecimal.ZERO) > 0) {
                    return value;
                }
            } catch (NumberFormatException ignored) {
                // Try the next, broader template.
            }
        }
        return null;
    }

    private static long parseAmountFen(String raw) {
        try {
            BigDecimal value = new BigDecimal(raw.replace(",", ""));
            return toAmountFen(value);
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private static long toAmountFen(BigDecimal yuan) {
        try {
            long value = yuan.movePointRight(2).setScale(0, RoundingMode.HALF_UP).longValueExact();
            return value > 0 && value <= MAX_AMOUNT_FEN ? value : -1;
        } catch (ArithmeticException e) {
            return -1;
        }
    }

    private static boolean containsAny(String haystack, String[] words) {
        if (haystack == null) {
            return false;
        }
        for (String word : words) {
            if (haystack.contains(word)) {
                return true;
            }
        }
        return false;
    }
}
