CREATE TABLE IF NOT EXISTS ar_wiki_project_owner (
  project_id varchar(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  merchant_id int NULL,
  version int NOT NULL DEFAULT 0,
  updated_by int NULL,
  updated_ms bigint NULL,
  CONSTRAINT fk_ar_wiki_project_owner_merchant FOREIGN KEY (merchant_id) REFERENCES ar_merchant(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ar_wiki_project_owner_actor FOREIGN KEY (updated_by) REFERENCES ar_user(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO ar_wiki_project_owner (project_id) VALUES ('zhengding'), ('yuefei');

CREATE TABLE IF NOT EXISTS ar_wiki_project_share (
  id bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id varchar(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  token_hash char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  owner_version int NOT NULL,
  created_by int NOT NULL,
  creator_role varchar(7) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  creator_auth_version int NOT NULL,
  created_ms bigint NOT NULL,
  expires_ms bigint NOT NULL,
  revoked_ms bigint NULL,
  UNIQUE KEY uq_ar_wiki_project_share_token_hash (token_hash),
  KEY ix_ar_wiki_project_share_expires (expires_ms,id),
  KEY ix_ar_wiki_project_share_owner (project_id,owner_version,id),
  KEY ix_ar_wiki_project_share_creator (created_by,id),
  CONSTRAINT fk_ar_wiki_project_share_project FOREIGN KEY (project_id) REFERENCES ar_wiki_project_owner(project_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ar_wiki_project_share_creator FOREIGN KEY (created_by) REFERENCES ar_user(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
