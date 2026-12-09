UPDATE `files` SET `thumb_status` = 'pending' WHERE `kind` = 'video' AND `thumb_status` = 'failed';
