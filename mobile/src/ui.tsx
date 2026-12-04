import React, { useEffect, useRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, radius, spacing } from './theme';

export type IconName = React.ComponentProps<typeof Ionicons>['name'];

export function Icon({
  name,
  size = 20,
  color = colors.text,
  style,
}: {
  name: IconName;
  size?: number;
  color?: string;
  style?: StyleProp<{ opacity?: number }>;
}) {
  return <Ionicons name={name} size={size} color={color} style={style as never} />;
}

export function Screen({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <SafeAreaView style={[styles.screen, style]}>{children}</SafeAreaView>;
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <Text style={styles.sectionTitle}>{children}</Text>;
}

export function Label({ children }: { children: ReactNode }) {
  return <Text style={styles.label}>{children}</Text>;
}

export function ProgressBar({ ratio, height = 4 }: { ratio: number; height?: number }) {
  const clamped = Number.isFinite(ratio) ? Math.min(Math.max(ratio, 0), 1) : 0;
  return (
    <View style={[styles.progressTrack, { height }]}>
      <View style={[styles.progressFill, { width: `${clamped * 100}%`, height }]} />
    </View>
  );
}

export function PrimaryButton({
  label,
  onPress,
  disabled,
  busy,
  style,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.primaryButton,
        disabled ? styles.buttonDisabled : null,
        pressed ? styles.buttonPressed : null,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color="#04120a" />
      ) : (
        <Text style={styles.primaryButtonLabel}>{label}</Text>
      )}
    </Pressable>
  );
}

export function GhostButton({
  label,
  onPress,
  disabled,
  active,
  style,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.ghostButton,
        active ? styles.ghostButtonActive : null,
        disabled ? styles.buttonDisabled : null,
        pressed ? styles.buttonPressed : null,
        style,
      ]}
    >
      <Text style={[styles.ghostButtonLabel, active ? styles.ghostButtonLabelActive : null]}>{label}</Text>
    </Pressable>
  );
}

export function Spinner({ size = 'large' }: { size?: 'small' | 'large' }) {
  return <ActivityIndicator size={size} color={colors.accent} />;
}

export function ErrorText({ children }: { children: ReactNode }) {
  return <Text style={styles.error}>{children}</Text>;
}

export function IconButton({
  icon,
  label,
  size = 24,
  color = colors.text,
  onPress,
  disabled,
  busy,
  style,
}: {
  icon: IconName;
  label?: string;
  size?: number;
  color?: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.iconButton,
        disabled ? styles.buttonDisabled : null,
        pressed ? styles.pressedIcon : null,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={color} />
      ) : (
        <Icon name={icon} size={size} color={color} />
      )}
    </Pressable>
  );
}

/**
 * Four bars that breathe while audio is playing and settle flat when it is not.
 * Height is animated on the JS driver because RN cannot animate height natively;
 * four small views at this frame rate are cheap.
 */
export function Equalizer({
  active = true,
  height = 20,
  color,
}: {
  active?: boolean;
  height?: number;
  color?: string;
}) {
  const values = useRef([0.3, 0.55, 0.4, 0.65].map((value) => new Animated.Value(value))).current;
  const tint = color ?? (active ? colors.accent : colors.dim);

  useEffect(() => {
    if (!active) {
      values.forEach((value) => {
        value.stopAnimation();
        Animated.timing(value, {
          toValue: 0.18,
          duration: 220,
          easing: Easing.out(Easing.quad),
          useNativeDriver: false,
        }).start();
      });
      return;
    }

    const loops = values.map((value, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(value, {
            toValue: 0.35 + Math.random() * 0.65,
            duration: 300 + index * 80,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: false,
          }),
          Animated.timing(value, {
            toValue: 0.2 + Math.random() * 0.45,
            duration: 280 + index * 60,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: false,
          }),
        ]),
      ),
    );

    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [active, values]);

  return (
    <View style={[styles.equalizer, { height }]}>
      {values.map((value, index) => (
        <Animated.View
          key={index}
          style={{
            width: 4,
            borderRadius: 2,
            backgroundColor: tint,
            opacity: active ? 1 : 0.5,
            height: value.interpolate({ inputRange: [0, 1], outputRange: [3, height] }),
          }}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    marginBottom: spacing.sm,
  },
  label: {
    color: colors.dim,
    fontSize: 12,
    marginBottom: spacing.xs,
  },
  progressTrack: {
    width: '100%',
    backgroundColor: colors.cardAlt,
    borderRadius: 99,
    overflow: 'hidden',
  },
  progressFill: {
    backgroundColor: colors.accent,
    borderRadius: 99,
  },
  primaryButton: {
    backgroundColor: colors.accent,
    borderRadius: radius.lg,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  primaryButtonLabel: {
    color: '#04120a',
    fontWeight: '800',
    fontSize: 15,
    letterSpacing: 0.3,
  },
  ghostButton: {
    borderRadius: radius.lg,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.cardAlt,
    alignItems: 'center',
  },
  ghostButtonActive: {
    borderColor: colors.accent,
    backgroundColor: 'rgba(29,185,84,0.16)',
  },
  ghostButtonLabel: {
    color: colors.text,
    fontWeight: '600',
    fontSize: 13,
  },
  ghostButtonLabelActive: {
    color: colors.accent,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.75,
  },
  pressedIcon: {
    opacity: 0.6,
    transform: [{ scale: 0.94 }],
  },
  error: {
    color: colors.danger,
    fontSize: 13,
    lineHeight: 18,
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  equalizer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 3,
  },
});
