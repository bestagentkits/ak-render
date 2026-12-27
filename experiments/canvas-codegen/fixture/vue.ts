import { defineComponent, h, type PropType } from 'vue';

export const Panel = defineComponent({
  props: { variant: { type: String as PropType<'ink' | 'paper'>, required: true } },
  setup(props, { slots }) {
    return () => h('section', { 'data-variant': props.variant }, slots.default?.());
  },
});
export const Heading = defineComponent({
  props: { level: { type: Number as PropType<1 | 2 | 3>, required: true } },
  setup(props, { slots }) {
    return () => h(`h${props.level}`, slots.default?.());
  },
});
export const Label = defineComponent({
  props: { tone: { type: String as PropType<'accent' | 'muted'>, required: true } },
  setup(props, { slots }) {
    return () => h('span', { 'data-tone': props.tone }, slots.default?.());
  },
});
