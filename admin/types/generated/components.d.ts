import type { Schema, Struct } from '@strapi/strapi';

export interface AdditionalColor extends Struct.ComponentSchema {
  collectionName: 'components_additional_colors';
  info: {
    displayName: 'Color';
  };
  attributes: {
    colors: Schema.Attribute.Relation<'oneToMany', 'api::color.color'>;
  };
}

export interface ArticleFaq extends Struct.ComponentSchema {
  collectionName: 'components_article_faqs';
  info: {
    description: '';
    displayName: 'faq';
  };
  attributes: {
    answer: Schema.Attribute.Text & Schema.Attribute.Required;
    question: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        maxLength: 255;
      }>;
  };
}

export interface CompanionPick extends Struct.ComponentSchema {
  collectionName: 'components_companion_picks';
  info: {
    displayName: 'Companion product';
  };
  attributes: {
    targetDocumentId: Schema.Attribute.String &
      Schema.Attribute.CustomField<
        'global::document-picker',
        {
          context: 'companion';
          target: 'api::product.product';
        }
      >;
  };
}

export interface CompanionRule extends Struct.ComponentSchema {
  collectionName: 'components_companion_rules';
  info: {
    description: 'Kind: hookah-full, hookah-shaft, tobacco, coal or accessory:<type slug>. Up to 6 products.';
    displayName: 'Companion rule';
  };
  attributes: {
    kind: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.CustomField<'global::companion-kind'>;
    products: Schema.Attribute.Component<'companion.pick', true>;
    title: Schema.Attribute.String;
  };
}

export interface CompatibilityItem extends Struct.ComponentSchema {
  collectionName: 'components_compatibility_items';
  info: {
    displayName: 'Compatible part';
  };
  attributes: {
    fitRu: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        maxLength: 100;
      }>;
    fitUk: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        maxLength: 100;
      }>;
    targetDocumentId: Schema.Attribute.String &
      Schema.Attribute.CustomField<
        'global::document-picker',
        {
          target: 'api::product.product';
        }
      >;
    verificationNote: Schema.Attribute.Text &
      Schema.Attribute.Required &
      Schema.Attribute.Private;
  };
}

export interface FiltersFilter extends Struct.ComponentSchema {
  collectionName: 'components_filters_filters';
  info: {
    displayName: 'filter';
  };
  attributes: {
    filter: Schema.Attribute.JSON;
    page: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

export interface ProductsAccessory extends Struct.ComponentSchema {
  collectionName: 'components_products_accessories';
  info: {
    displayName: 'Accessory';
  };
  attributes: {
    accessory: Schema.Attribute.Relation<
      'oneToOne',
      'api::accessory.accessory'
    >;
  };
}

export interface ProductsAccessoryType extends Struct.ComponentSchema {
  collectionName: 'components_products_accessory_types';
  info: {
    description: '';
    displayName: 'accessoryType';
  };
  attributes: {
    bowl: Schema.Attribute.Relation<'oneToOne', 'api::bowl.bowl'>;
    calaud: Schema.Attribute.Relation<'oneToOne', 'api::calaud.calaud'>;
    flask: Schema.Attribute.Relation<'oneToOne', 'api::flask.flask'>;
    heat_regulator: Schema.Attribute.Relation<
      'oneToOne',
      'api::heat-regulator.heat-regulator'
    >;
    hose: Schema.Attribute.Relation<'oneToOne', 'api::hose.hose'>;
    mouthpiece: Schema.Attribute.Relation<
      'oneToOne',
      'api::mouthpiece.mouthpiece'
    >;
    personal_mouthpiece: Schema.Attribute.Relation<
      'oneToOne',
      'api::personal-mouthpiece.personal-mouthpiece'
    >;
    saucer: Schema.Attribute.Relation<'oneToOne', 'api::saucer.saucer'>;
    tong: Schema.Attribute.Relation<'oneToOne', 'api::tong.tong'>;
  };
}

export interface ProductsBong extends Struct.ComponentSchema {
  collectionName: 'components_products_bongs';
  info: {
    description: '';
    displayName: 'bong';
  };
  attributes: {
    bong: Schema.Attribute.Relation<'oneToOne', 'api::bong.bong'>;
  };
}

export interface ProductsCoal extends Struct.ComponentSchema {
  collectionName: 'components_products_coals';
  info: {
    description: '';
    displayName: 'coal';
  };
  attributes: {
    coal: Schema.Attribute.Relation<'oneToOne', 'api::coal.coal'>;
  };
}

export interface ProductsHookah extends Struct.ComponentSchema {
  collectionName: 'components_products_hookahs';
  info: {
    description: '';
    displayName: 'Hookah';
  };
  attributes: {
    accessory: Schema.Attribute.Relation<
      'oneToOne',
      'api::accessory.accessory'
    >;
    bong: Schema.Attribute.Relation<'oneToOne', 'api::bong.bong'>;
    coal: Schema.Attribute.Relation<'oneToOne', 'api::coal.coal'>;
    hookah: Schema.Attribute.Relation<'oneToOne', 'api::hookah.hookah'>;
    pod: Schema.Attribute.Relation<'oneToOne', 'api::pod.pod'>;
    tobacco: Schema.Attribute.Relation<'oneToOne', 'api::tobacco.tobacco'>;
  };
}

export interface ProductsPod extends Struct.ComponentSchema {
  collectionName: 'components_products_pods';
  info: {
    description: '';
    displayName: 'pod';
  };
  attributes: {
    pod: Schema.Attribute.Relation<'oneToOne', 'api::pod.pod'>;
  };
}

export interface ProductsTobacco extends Struct.ComponentSchema {
  collectionName: 'components_products_tobaccos';
  info: {
    description: '';
    displayName: 'tobacco';
  };
  attributes: {
    tobacco: Schema.Attribute.Relation<'oneToOne', 'api::tobacco.tobacco'>;
    weight: Schema.Attribute.Relation<'oneToOne', 'api::weight.weight'>;
  };
}

export interface StyleColors extends Struct.ComponentSchema {
  collectionName: 'components_style_colors';
  info: {
    description: '';
    displayName: 'Colors';
  };
  attributes: {
    color: Schema.Attribute.Relation<'oneToOne', 'api::color.color'>;
    gallery: Schema.Attribute.Media<'images', true>;
  };
}

declare module '@strapi/strapi' {
  export namespace Public {
    export interface ComponentSchemas {
      'additional.color': AdditionalColor;
      'article.faq': ArticleFaq;
      'companion.pick': CompanionPick;
      'companion.rule': CompanionRule;
      'compatibility.item': CompatibilityItem;
      'filters.filter': FiltersFilter;
      'products.accessory': ProductsAccessory;
      'products.accessory-type': ProductsAccessoryType;
      'products.bong': ProductsBong;
      'products.coal': ProductsCoal;
      'products.hookah': ProductsHookah;
      'products.pod': ProductsPod;
      'products.tobacco': ProductsTobacco;
      'style.colors': StyleColors;
    }
  }
}
