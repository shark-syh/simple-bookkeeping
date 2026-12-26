package com.jianzhang.app.autobook;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class WechatNotificationParserTest {
    @Test
    public void parsesPaymentNotification() {
        WechatNotificationParser.Parsed parsed =
                WechatNotificationParser.parse("微信支付", "已支付¥0.01");
        assertNotNull(parsed);
        assertEquals("expense", parsed.direction);
        assertEquals("payment", parsed.kind);
        assertEquals(1L, parsed.amountFen);
        assertEquals(1, parsed.count);
    }

    @Test
    public void parsesGroupedPaymentWithoutDoubleCounting() {
        WechatNotificationParser.Parsed parsed =
                WechatNotificationParser.parse("微信支付", "[2条]微信支付: 已支付¥0.30");
        assertNotNull(parsed);
        assertEquals("expense", parsed.direction);
        assertEquals(30L, parsed.amountFen);
        assertEquals(2, parsed.count);
    }

    @Test
    public void parsesGroupedReceipt() {
        WechatNotificationParser.Parsed parsed =
                WechatNotificationParser.parse("微信收款助手", "[4条]微信收款助手: [店员消息]收款到账0.01元");
        assertNotNull(parsed);
        assertEquals("income", parsed.direction);
        assertEquals("receipt", parsed.kind);
        assertEquals(1L, parsed.amountFen);
        assertEquals(4, parsed.count);
    }

    @Test
    public void parsesRefundAsIncome() {
        WechatNotificationParser.Parsed parsed =
                WechatNotificationParser.parse("微信支付", "已退款¥12.34");
        assertNotNull(parsed);
        assertEquals("income", parsed.direction);
        assertEquals("refund", parsed.kind);
        assertEquals(1234L, parsed.amountFen);
    }

    @Test
    public void parsesAmountWithoutCurrencySymbol() {
        WechatNotificationParser.Parsed parsed =
                WechatNotificationParser.parse("微信支付", "已支付0.50元");
        assertNotNull(parsed);
        assertEquals(50L, parsed.amountFen);
    }

    @Test
    public void ignoresChatMessageEvenWhenTextLooksLikePayment() {
        assertNull(WechatNotificationParser.parse("张三", "微信支付: 已支付¥10.00"));
        assertNull(WechatNotificationParser.parse("张三", "已支付¥10.00"));
    }

    @Test
    public void ignoresHiddenOrUnrelatedNotifications() {
        assertNull(WechatNotificationParser.parse("微信支付", "内容已隐藏"));
        assertNull(WechatNotificationParser.parse("微信支付", "你有一笔新消息"));
        assertNull(WechatNotificationParser.parse("张三", "你好"));
    }

    @Test
    public void parsesCountFromTitle() {
        WechatNotificationParser.Parsed parsed =
                WechatNotificationParser.parse("[3条]微信支付", "已支付¥1");
        assertNotNull(parsed);
        assertEquals(3, parsed.count);
        assertEquals(100L, parsed.amountFen);
    }

    @Test
    public void parsesPaymentAmountsFromDifferentTemplates() {
        assertExpense("支付成功，实付¥8.50，原价¥10.00", 850L);
        assertExpense("你已成功向麦当劳付款29.90元", 2990L);
        assertExpense("已支付¥12.00，可用余额¥100.00", 1200L);
        assertExpense("支付完成 订单状态 支付成功 订单尾号 5159 支付总额 ¥1.00", 100L);
        assertExpense("使用零钱支付 ¥1.00 本次奖励 你有最高10元红包待领取", 100L);
        assertExpense("转账给朋友¥100.00", 10000L);
        assertExpense("你发了一个红包¥10.00", 1000L);
    }

    @Test
    public void parsesThousandsSeparatorWithoutTruncatingTheAmount() {
        assertExpense("已支付¥1,234.50", 123450L);
    }

    @Test
    public void parsesGenericWechatServiceTitles() {
        WechatNotificationParser.Parsed fromWechat =
                WechatNotificationParser.parse("微信", "已支付¥12.00");
        assertNotNull(fromWechat);
        assertEquals(1200L, fromWechat.amountFen);

        WechatNotificationParser.Parsed fromService =
                WechatNotificationParser.parse("服务通知", "微信支付 已支付¥12.00");
        assertNotNull(fromService);
        assertEquals(1200L, fromService.amountFen);

        WechatNotificationParser.Parsed change =
                WechatNotificationParser.parse("服务通知", "使用零钱支付 ¥1.00");
        assertNotNull(change);
        assertEquals(100L, change.amountFen);
    }

    @Test
    public void parsesAmountOnlyBroadNotification() {
        assertExpense("¥12.00", 1200L);
    }

    @Test
    public void ignoresPendingFailedIncomingAndMarketingNotifications() {
        assertNull(WechatNotificationParser.parse("微信支付", "支付成功"));
        assertNull(WechatNotificationParser.parse("微信支付", "待支付 ¥12.00"));
        assertNull(WechatNotificationParser.parse("微信支付", "支付失败 ¥12.00"));
        assertNull(WechatNotificationParser.parse("微信支付", "朋友向你转账¥100.00"));
        assertNull(WechatNotificationParser.parse("微信支付", "你领取了朋友的红包¥10.00"));
        assertNull(WechatNotificationParser.parse("微信支付", "本次奖励 你有最高10元红包待领取"));
        assertNull(WechatNotificationParser.parse("微信支付", "送你一张¥5优惠券，点击领取"));
    }

    @Test
    public void stillParsesReceiptsAndRefundsAsIncome() {
        WechatNotificationParser.Parsed receipt =
                WechatNotificationParser.parse("微信支付", "已收款¥12.34");
        assertNotNull(receipt);
        assertEquals("income", receipt.direction);
        assertEquals("receipt", receipt.kind);
        assertEquals(1234L, receipt.amountFen);

        WechatNotificationParser.Parsed refund =
                WechatNotificationParser.parse("微信支付", "已退款¥1,234.50");
        assertNotNull(refund);
        assertEquals("income", refund.direction);
        assertEquals("refund", refund.kind);
        assertEquals(123450L, refund.amountFen);
    }

    private static void assertExpense(String text, long expectedFen) {
        WechatNotificationParser.Parsed parsed =
                WechatNotificationParser.parse("微信支付", text);
        assertNotNull("expected expense: " + text, parsed);
        assertEquals("expense", parsed.direction);
        assertEquals("payment", parsed.kind);
        assertEquals(expectedFen, parsed.amountFen);
    }
}
